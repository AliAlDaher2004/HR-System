import { getDb, schema } from '../../db';
import { getSystemSettings } from './settings-service';
import { monthPeriod } from '../utils/month-period';
import { eq, and, sql, desc, gte, lte, getTableColumns } from 'drizzle-orm';
import { UserSession, RBAC, AuthorizationError, requireRole, assertCanApproveAttendance } from '../auth/rbac';
import { logAuditEvent } from '../auth/audit';
import { assertNoApprovedLeave, hasApprovedLeave } from './leave-ledger-service';

export type AttendanceType = 'PRESENT' | 'ABSENT' | 'EXCUSED_ABSENCE' | 'UNEXCUSED_ABSENCE' | 'PAID_LEAVE' | 'UNPAID_LEAVE' | 'HOLIDAY';
export type AttendanceStatus = 'DRAFT' | 'APPROVED';

export interface ShiftCalculation {
  workHours: number | null;
  workedMinutes: number | null;
  lateMinutes: number | null;
}

import { formatDurationArabic, parseTimeToMinutes, calculateEarlyDepartureMinutes, calculateLateMinutes } from '../utils/time';
import { getEmployeeShiftCode } from '../utils/shift';
export { formatDurationArabic, parseTimeToMinutes, calculateEarlyDepartureMinutes, calculateLateMinutes, getEmployeeShiftCode };

export interface ShiftInfo {
  shiftCode: 'MORNING' | 'EVENING' | 'CUSTOM';
  shiftName: string;
  schedStart: string;
  schedEnd: string;
}

export function detectShift(
  arrivalTimeStr: string,
  empOverrideStart?: string | null,
  empOverrideEnd?: string | null,
  settings?: any
): ShiftInfo {
  // Normalize legacy 16:30 to 17:00
  let normStart = empOverrideStart;
  let normEnd = empOverrideEnd;
  if (normStart === '16:30' || normStart === '16:30:00') normStart = '17:00';
  if (normEnd === '16:30' || normEnd === '16:30:00') normEnd = '17:00';

  const defaultMorningStart = normStart || settings?.morningShiftStartTime || settings?.defaultWorkStartTime || '08:00';
  const defaultMorningEnd = normEnd || settings?.morningShiftEndTime || settings?.defaultWorkEndTime || '17:00';

  const defaultEveningStart = normStart || settings?.eveningShiftStartTime || '17:00';
  const defaultEveningEnd = normEnd || settings?.eveningShiftEndTime || '01:00';

  if (!arrivalTimeStr) {
    return {
      shiftCode: 'MORNING',
      shiftName: 'الوردية الصباحية',
      schedStart: defaultMorningStart.slice(0, 5),
      schedEnd: defaultMorningEnd.slice(0, 5),
    };
  }

  const arrivalMinutes = parseTimeToMinutes(arrivalTimeStr);

  // If entry time is 17:00 or later (1020 mins) or before 06:00 AM (< 360 mins): EVENING SHIFT (5:00 PM to 1:00 AM)
  // Also accommodate 16:30 as evening shift arrival if entered near transition
  if (arrivalMinutes >= 16 * 60 + 30 || arrivalMinutes < 6 * 60) {
    return {
      shiftCode: 'EVENING',
      shiftName: 'الوردية المسائية',
      schedStart: defaultEveningStart.slice(0, 5),
      schedEnd: defaultEveningEnd.slice(0, 5),
    };
  }

  // Morning Shift (08:00 AM to 05:00 PM)
  return {
    shiftCode: 'MORNING',
    shiftName: 'الوردية الصباحية',
    schedStart: defaultMorningStart.slice(0, 5),
    schedEnd: defaultMorningEnd.slice(0, 5),
  };
}

export function calculateShift(
  clockIn: Date | null,
  clockOut: Date | null,
  breakMinutes: number = 0,
  scheduledInTimeStr?: string | null,
  workDateStr?: string
): ShiftCalculation {
  if (!clockIn || !clockOut) {
    return { workHours: null, workedMinutes: null, lateMinutes: null };
  }

  let diffMs = clockOut.getTime() - clockIn.getTime();
  if (diffMs < 0) {
    diffMs += 24 * 60 * 60 * 1000;
  }

  const durationMinutes = Math.floor(diffMs / (1000 * 60));
  if (durationMinutes > 24 * 60) {
    throw new Error('مدة الوردية لا يمكن أن تتجاوز 24 ساعة.');
  }

  if (breakMinutes > durationMinutes) {
    throw new Error('مدة الاستراحة لا يمكن أن تتجاوز إجمالي وقت الوردية.');
  }

  const workedMinutes = Math.max(0, durationMinutes - breakMinutes);
  const workHours = Math.round((workedMinutes / 60) * 100) / 100;

  let lateMinutes: number | null = null;
  if (scheduledInTimeStr) {
    const schedMins = parseTimeToMinutes(scheduledInTimeStr);
    const clockInMins = clockIn.getUTCHours() * 60 + clockIn.getUTCMinutes();
    lateMinutes = Math.max(0, clockInMins - schedMins);
  }

  return {
    workHours,
    workedMinutes,
    lateMinutes,
  };
}

export async function isAttendanceLocked(employeeId: string, workDate: string): Promise<boolean> {
  const db = getDb();
  const [closedPayroll] = await db.select().from(schema.payroll).where(
    and(
      eq(schema.payroll.employeeId, employeeId),
      lte(schema.payroll.periodStart, workDate),
      gte(schema.payroll.periodEnd, workDate),
      sql`status IN ('APPROVED', 'PAID')`
    )
  );
  return Boolean(closedPayroll);
}

export async function getLockedEmployeeIds(workDate: string): Promise<Set<string>> {
  const db = getDb();
  const closedPayrolls = await db.select({ employeeId: schema.payroll.employeeId }).from(schema.payroll).where(
    and(
      lte(schema.payroll.periodStart, workDate),
      gte(schema.payroll.periodEnd, workDate),
      sql`status IN ('APPROVED', 'PAID')`
    )
  );
  return new Set(closedPayrolls.map((p: { employeeId: string }) => p.employeeId));
}

export async function getAttendanceRecords(
  actor: UserSession,
  filters: {
    employeeId?: string;
    startDate?: string;
    endDate?: string;
    status?: AttendanceStatus;
    attendanceType?: AttendanceType;
  }
) {
  const db = getDb();
  let query = db.select({
    id: schema.attendance.id,
    employeeId: schema.attendance.employeeId,
    employeeName: schema.employees.name,
    employeeNo: schema.employees.employeeNo,
    department: schema.employees.department,
    workDate: schema.attendance.workDate,
    scheduledIn: schema.attendance.scheduledIn,
    clockIn: schema.attendance.clockIn,
    clockOut: schema.attendance.clockOut,
    breakMinutes: schema.attendance.breakMinutes,
    workedMinutes: schema.attendance.workedMinutes,
    lateMinutes: schema.attendance.lateMinutes,
    earlyDeparture: schema.attendance.earlyDeparture,
    earlyDepartureMinutes: schema.attendance.earlyDepartureMinutes,
    departureReason: schema.attendance.departureReason,
    departureRecordedBy: schema.attendance.departureRecordedBy,
    departureRecordedAt: schema.attendance.departureRecordedAt,
    attendanceType: schema.attendance.attendanceType,
    unpaidDays: schema.attendance.unpaidDays,
    approvedOtHours: schema.attendance.approvedOtHours,
    penaltyAmount: schema.attendance.penaltyAmount,
    penaltyReason: schema.attendance.penaltyReason,
    deliveryAllowance: schema.attendance.deliveryAllowance,
    deliveryReason: schema.attendance.deliveryReason,
    status: schema.attendance.status,
    leaveId: schema.attendance.leaveId,
    notes: schema.attendance.notes,
    createdAt: schema.attendance.createdAt,
    updatedAt: schema.attendance.updatedAt,
  })
  .from(schema.attendance)
  .innerJoin(schema.employees, eq(schema.attendance.employeeId, schema.employees.id));

  const conditions = [];
  if (filters.employeeId) conditions.push(eq(schema.attendance.employeeId, filters.employeeId));
  if (filters.status) conditions.push(eq(schema.attendance.status, filters.status));
  if (filters.attendanceType) conditions.push(eq(schema.attendance.attendanceType, filters.attendanceType));
  if (filters.startDate) conditions.push(gte(schema.attendance.workDate, filters.startDate));
  if (filters.endDate) conditions.push(lte(schema.attendance.workDate, filters.endDate));

  return conditions.length > 0
    ? await query.where(and(...conditions)).orderBy(desc(schema.attendance.workDate))
    : await query.orderBy(desc(schema.attendance.workDate));
}

function attendanceSheetRow(row: any, settings: any, balanceMap = new Map<string, any>(), mayViewBalances = false) {
  const remaining = (balance: any) => balance ? Math.max(0, Math.round((Number(balance.openingDays) + Number(balance.grantedDays) + Number(balance.adjustmentDays) - Number(balance.usedDays)) * 100) / 100) : 0;
  const defaultStart = settings?.defaultWorkStartTime || '08:00:00';
  const defaultEnd = settings?.defaultWorkEndTime || '17:00:00';
  const emp = row.employee, att = row.attendance;
  const schedIn = att?.scheduledIn || emp.workStartTime || defaultStart;
  const shift = detectShift(schedIn.slice(0, 5), att?.scheduledIn || emp.workStartTime, emp.workEndTime, settings);
  const isEvening = getEmployeeShiftCode(schedIn) === 'EVENING';
  const sick = balanceMap.get(`${emp.id}:SICK`), annual = balanceMap.get(`${emp.id}:ANNUAL`);
  return {
    employee: emp, attendance: att || null, leaveType: row.leaveType || null, isLocked: row.isLocked,
    sickRemaining: mayViewBalances ? remaining(sick) : null, annualRemaining: mayViewBalances ? remaining(annual) : null,
    hasSickBalance: !!sick, hasAnnualBalance: !!annual, scheduledIn: schedIn, scheduledOut: shift.schedEnd || defaultEnd,
    breakMinutes: att?.breakMinutes ?? (isEvening ? (emp.breakMinutes != null && emp.breakMinutes !== 60 ? emp.breakMinutes : 0) : (emp.breakMinutes ?? settings?.defaultBreakMinutes ?? 60)),
    isMarked: !!att, status: att?.status || 'DRAFT', attendanceType: att?.attendanceType || null,
    lateMinutes: att?.lateMinutes ?? 0, workedMinutes: att?.workedMinutes ?? 0,
    earlyDeparture: att?.earlyDeparture ?? false, earlyDepartureMinutes: att?.earlyDepartureMinutes ?? 0,
    approvedOtHours: Number(att?.approvedOtHours || 0), penaltyAmount: Number(att?.penaltyAmount || 0),
    penaltyReason: att?.penaltyReason || null, deliveryAllowance: Number(att?.deliveryAllowance || 0), deliveryReason: att?.deliveryReason || null,
  };
}

export async function getDailyAttendanceSheet(actor: UserSession, workDate: string, department?: string, employeeId?: string) {
  const db = getDb();
  const rowsQuery = db.select({
    employee: { id: schema.employees.id, employeeNo: schema.employees.employeeNo, name: schema.employees.name,
      department: schema.employees.department, employmentType: schema.employees.employmentType,
      workStartTime: schema.employees.workStartTime, workEndTime: schema.employees.workEndTime, breakMinutes: schema.employees.breakMinutes },
    attendance: getTableColumns(schema.attendance),
    leaveType: schema.leaveBalances.leaveType,
    isLocked: sql<boolean>`EXISTS (SELECT 1 FROM payroll p WHERE p.employee_id = ${schema.employees.id}
      AND p.period_start <= ${workDate} AND p.period_end >= ${workDate} AND p.status IN ('APPROVED', 'PAID'))`,
  }).from(schema.employees)
    .leftJoin(schema.attendance, and(eq(schema.attendance.employeeId, schema.employees.id), eq(schema.attendance.workDate, workDate)))
    .leftJoin(schema.leaveRequests, eq(schema.leaveRequests.id, schema.attendance.leaveId))
    .leftJoin(schema.leaveBalances, eq(schema.leaveBalances.id, schema.leaveRequests.balanceId))
    .where(and(lte(schema.employees.startDate, workDate),
      department ? eq(schema.employees.department, department) : undefined,
      employeeId ? eq(schema.employees.id, employeeId) : undefined,
      sql`(${schema.employees.endDate} IS NULL OR ${schema.employees.endDate} >= ${workDate} OR ${schema.attendance.id} IS NOT NULL)`,
      sql`(${schema.employees.status} = 'ACTIVE' OR (${schema.employees.endDate} IS NOT NULL AND ${schema.employees.endDate} >= ${workDate}) OR ${schema.attendance.id} IS NOT NULL)`))
    .orderBy(schema.employees.department, schema.employees.employeeNo);
  const mayViewBalances = ['ADMIN', 'HR'].includes(actor.role);
  const balancesQuery = mayViewBalances ? db.select({
    ...getTableColumns(schema.leaveBalances),
    usedDays: sql`COALESCE(SUM(COALESCE(${schema.leaveRequests.paidDays}, CASE WHEN ${schema.leaveRequests.paid} THEN ${schema.leaveRequests.chargeDays} ELSE 0 END)), 0)`,
  }).from(schema.leaveBalances).leftJoin(schema.leaveRequests, and(
    eq(schema.leaveRequests.balanceId, schema.leaveBalances.id), eq(schema.leaveRequests.status, 'APPROVED')))
    .where(and(eq(schema.leaveBalances.year, Number(workDate.slice(0, 4))), employeeId ? eq(schema.leaveBalances.employeeId, employeeId) : undefined))
    .groupBy(schema.leaveBalances.id) : Promise.resolve([]);
  const [settings, rows, balances] = await Promise.all([getSystemSettings(), rowsQuery, balancesQuery]);
  const balanceMap = new Map<string, any>(balances.map((b: any) => [`${b.employeeId}:${b.leaveType}`, b]));
  return rows.map((row: any) => attendanceSheetRow(row, settings, balanceMap, mayViewBalances));
}

/** Read-only batch report: one attendance query for the entire month. */
export async function getMonthlyAttendancePrintSheets(actor: UserSession, month: string, filters?: {
  shift?: 'ALL' | 'MORNING' | 'EVENING'; department?: string;
}) {
  requireRole(actor, ['ADMIN', 'HR', 'ACCOUNTANT', 'SUPERVISOR']);
  const period = monthPeriod(month);
  const db = getDb();
  const [settings, records] = await Promise.all([
    getSystemSettings(),
    db.select({
      workDate: sql<string>`to_char(calendar.work_date, 'YYYY-MM-DD')`,
      employee: { id: schema.employees.id, employeeNo: schema.employees.employeeNo, name: schema.employees.name,
        department: schema.employees.department, employmentType: schema.employees.employmentType,
        workStartTime: schema.employees.workStartTime, workEndTime: schema.employees.workEndTime, breakMinutes: schema.employees.breakMinutes },
      attendance: getTableColumns(schema.attendance),
      leaveType: schema.leaveBalances.leaveType,
    }).from(schema.employees)
      .innerJoin(sql`generate_series(${period.startDate}::timestamp, ${period.endDate}::timestamp, interval '1 day') AS calendar(work_date)`, sql`TRUE`)
      .leftJoin(schema.attendance, and(eq(schema.attendance.employeeId, schema.employees.id), sql`${schema.attendance.workDate} = calendar.work_date::date`))
      .leftJoin(schema.leaveRequests, eq(schema.leaveRequests.id, schema.attendance.leaveId))
      .leftJoin(schema.leaveBalances, eq(schema.leaveBalances.id, schema.leaveRequests.balanceId))
      .where(and(sql`${schema.employees.startDate} <= calendar.work_date::date`,
        filters?.department ? eq(schema.employees.department, filters.department) : undefined,
        sql`(${schema.employees.endDate} IS NULL OR ${schema.employees.endDate} >= calendar.work_date::date OR ${schema.attendance.id} IS NOT NULL)`,
        sql`(${schema.employees.status} = 'ACTIVE' OR (${schema.employees.endDate} IS NOT NULL AND ${schema.employees.endDate} >= calendar.work_date::date) OR ${schema.attendance.id} IS NOT NULL)`))
      .orderBy(sql`calendar.work_date`, schema.employees.department, schema.employees.employeeNo),
  ]);
  const days = period.dates.map(workDate => ({ workDate, rows: [] as ReturnType<typeof attendanceSheetRow>[] }));
  const map = new Map(days.map(day => [day.workDate, day.rows]));
  for (const record of records) {
    const row = attendanceSheetRow(record, settings);
    if (filters?.shift && filters.shift !== 'ALL' && getEmployeeShiftCode(row.scheduledIn) !== filters.shift) continue;
    map.get(record.workDate)?.push(row);
  }
  const departments = [...new Set<string>(records.map((row: any) => String(row.employee.department)))].sort();
  return { month, ...period, settings, days, departments };
}

export async function markPresent(
  actor: UserSession,
  employeeId: string,
  workDate: string,
  actualArrivalTime?: string
) {
  const db = getDb();
  await assertNoApprovedLeave(employeeId, workDate);
  const locked = await isAttendanceLocked(employeeId, workDate);
  if (locked) {
    throw new Error(`لا يمكن تسجيل أو تعديل الحضور لتاريخ (${workDate}) لأن كشف راتب هذه الفترة معتمد أو مدفوع مسبقاً.`);
  }

  const [emp] = await db.select().from(schema.employees).where(eq(schema.employees.id, employeeId));
  if (!emp) throw new Error('الموظف غير موجود');

  const settings = await getSystemSettings();
  let arrivalTimeStr = actualArrivalTime || (emp.workStartTime ? emp.workStartTime.slice(0, 5) : (settings?.defaultWorkStartTime ? settings.defaultWorkStartTime.slice(0, 5) : '08:00'));

  const shift = detectShift(arrivalTimeStr, emp.workStartTime, emp.workEndTime, settings);
  const schedStart = shift.schedStart;
  const schedEnd = shift.schedEnd;
  const isEvening = shift.shiftCode === 'EVENING';
  const breakMins = isEvening
    ? (emp.breakMinutes !== null && emp.breakMinutes !== undefined && emp.breakMinutes !== 60 ? emp.breakMinutes : 0)
    : (emp.breakMinutes !== null && emp.breakMinutes !== undefined ? emp.breakMinutes : (settings?.defaultBreakMinutes ?? 60));

  const schedStartMinutes = parseTimeToMinutes(schedStart);
  const actualArrivalMinutes = parseTimeToMinutes(arrivalTimeStr);

  // Exact minute calculation (never rounded) relative to detected shift start
  const lateMinutes = Math.max(0, actualArrivalMinutes - schedStartMinutes);

  const schedEndMinutes = parseTimeToMinutes(schedEnd === '00:00' ? '24:00' : schedEnd);
  const clockInDate = new Date(`${workDate}T${arrivalTimeStr.padStart(5, '0')}:00Z`);
  const clockOutDate = new Date(`${workDate}T${schedEnd.slice(0, 5)}:00Z`);

  let durationMinutes = schedEndMinutes - actualArrivalMinutes;
  if (durationMinutes < 0) durationMinutes += 24 * 60;
  const workedMinutes = Math.max(0, durationMinutes - breakMins);

  const [existing] = await db.select().from(schema.attendance).where(
    and(
      eq(schema.attendance.employeeId, employeeId),
      eq(schema.attendance.workDate, workDate)
    )
  );

  const notesText = lateMinutes > 0
    ? `[${shift.shiftName}] تأخير ${lateMinutes} دقيقة عن موعد الحضور (${schedStart})`
    : `[${shift.shiftName}] حضور في الموعد (${schedStart})`;

  let result;
  if (existing) {
    // If the shift scheduled start time changed, recalculate clockOut and workedMinutes accordingly
    const shiftChanged = existing.scheduledIn !== schedStart;
    const finalClockOut = shiftChanged ? clockOutDate : (existing.clockOut || clockOutDate);
    const finalWorkedMinutes = shiftChanged ? workedMinutes : (existing.workedMinutes > 0 ? existing.workedMinutes : workedMinutes);

    const [updated] = await db.update(schema.attendance)
      .set({
        scheduledIn: schedStart,
        clockIn: clockInDate,
        clockOut: finalClockOut,
        breakMinutes: breakMins,
        workedMinutes: finalWorkedMinutes,
        lateMinutes,
        attendanceType: 'PRESENT',
        unpaidDays: '0.00',
        notes: notesText,
        updatedBy: actor.id,
        updatedAt: new Date(),
      })
      .where(eq(schema.attendance.id, existing.id))
      .returning();
    result = updated;
  } else {
    const [inserted] = await db.insert(schema.attendance)
      .values({
        employeeId,
        workDate,
        scheduledIn: schedStart,
        clockIn: clockInDate,
        clockOut: clockOutDate,
        breakMinutes: breakMins,
        workedMinutes,
        lateMinutes,
        earlyDeparture: false,
        earlyDepartureMinutes: 0,
        attendanceType: 'PRESENT',
        unpaidDays: '0.00',
        approvedOtHours: '0.00',
        status: 'DRAFT',
        notes: notesText,
        createdBy: actor.id,
        updatedBy: actor.id,
      })
      .returning();
    result = inserted;
  }

  await logAuditEvent({
    actor,
    tableName: 'attendance',
    recordId: result.id,
    action: lateMinutes > 0 ? 'ATTENDANCE_LATE' : 'ATTENDANCE_PRESENT',
    metadata: {
      employeeId,
      workDate,
      arrivalTime: arrivalTimeStr,
      lateMinutes,
    },
  });

  return result;
}

export async function markLate(
  actor: UserSession,
  employeeId: string,
  workDate: string,
  actualArrivalTime: string
) {
  if (!actualArrivalTime) {
    throw new Error('وقت الحضور الفعلي مطلوب لتسجيل التأخير');
  }
  return markPresent(actor, employeeId, workDate, actualArrivalTime);
}

export async function markAbsent(
  actor: UserSession,
  employeeId: string,
  workDate: string,
  absenceType: 'EXCUSED_ABSENCE' | 'UNEXCUSED_ABSENCE' | 'ABSENT' = 'UNEXCUSED_ABSENCE',
  reason?: string
) {
  const db = getDb();
  await assertNoApprovedLeave(employeeId, workDate);
  const locked = await isAttendanceLocked(employeeId, workDate);
  if (locked) {
    throw new Error(`لا يمكن تسجيل أو تعديل الغياب لتاريخ (${workDate}) لأن كشف راتب هذه الفترة معتمد أو مدفوع مسبقاً.`);
  }

  const isExcused = absenceType === 'EXCUSED_ABSENCE';
  const finalType: AttendanceType = isExcused ? 'EXCUSED_ABSENCE' : 'UNEXCUSED_ABSENCE';

  // Unexcused absence penalty: 2 days deduction (خصم يومين عن كل يوم غياب بدون عذر)
  // Excused absence: 1 day deduction
  const unpaidDaysVal = isExcused ? '1.00' : '2.00';
  const notesText = isExcused
    ? (reason ? `غياب بعذر: ${reason}` : 'غياب بعذر')
    : (reason ? `غياب بدون عذر: ${reason} (خصم يومين)` : 'غياب بدون عذر (خصم يومين عقوبة)');

  const [existing] = await db.select().from(schema.attendance).where(
    and(
      eq(schema.attendance.employeeId, employeeId),
      eq(schema.attendance.workDate, workDate)
    )
  );

  let result;
  if (existing) {
    const [updated] = await db.update(schema.attendance)
      .set({
        clockIn: null,
        clockOut: null,
        breakMinutes: 0,
        workedMinutes: 0,
        lateMinutes: 0,
        earlyDeparture: false,
        earlyDepartureMinutes: 0,
        departureReason: null,
        attendanceType: finalType,
        unpaidDays: unpaidDaysVal,
        notes: notesText,
        updatedBy: actor.id,
        updatedAt: new Date(),
      })
      .where(eq(schema.attendance.id, existing.id))
      .returning();
    result = updated;
  } else {
    const [inserted] = await db.insert(schema.attendance)
      .values({
        employeeId,
        workDate,
        clockIn: null,
        clockOut: null,
        breakMinutes: 0,
        workedMinutes: 0,
        lateMinutes: 0,
        earlyDeparture: false,
        earlyDepartureMinutes: 0,
        attendanceType: finalType,
        unpaidDays: unpaidDaysVal,
        approvedOtHours: '0.00',
        status: 'DRAFT',
        notes: notesText,
        createdBy: actor.id,
        updatedBy: actor.id,
      })
      .returning();
    result = inserted;
  }

  await logAuditEvent({
    actor,
    tableName: 'attendance',
    recordId: result.id,
    action: isExcused ? 'ATTENDANCE_ABSENT_EXCUSED' : 'ATTENDANCE_ABSENT_UNEXCUSED',
    metadata: { employeeId, workDate, absenceType: finalType, reason, unpaidDays: unpaidDaysVal },
  });

  return result;
}

export async function recordEarlyDeparture(
  actor: UserSession,
  attendanceId: string,
  clockOutTimeStr: string,
  departureReason?: string
) {
  const db = getDb();
  const [record] = await db.select().from(schema.attendance).where(eq(schema.attendance.id, attendanceId));
  if (!record) throw new Error('سجل الحضور غير موجود');

  const locked = await isAttendanceLocked(record.employeeId, record.workDate);
  if (locked) {
    throw new Error(`لا يمكن تسجيل المغادرة المبكرة لأن كشف راتب هذه الفترة معتمد أو مدفوع مسبقاً.`);
  }

  if (record.attendanceType !== 'PRESENT') {
    throw new Error('تسجيل المغادرة المبكرة متاح فقط للموظفين الحاضرين في هذا اليوم.');
  }

  const [emp] = await db.select().from(schema.employees).where(eq(schema.employees.id, record.employeeId));
  const settings = await getSystemSettings();

  // Determine base shift time: prefer stored scheduledIn or employee start time, then clockIn
  let shiftBaseTime = record.scheduledIn ? record.scheduledIn.slice(0, 5) : (emp?.workStartTime ? emp.workStartTime.slice(0, 5) : '08:00');
  if (record.clockIn) {
    const h = String(record.clockIn.getUTCHours()).padStart(2, '0');
    const m = String(record.clockIn.getUTCMinutes()).padStart(2, '0');
    shiftBaseTime = `${h}:${m}`;
  }

  const shift = detectShift(shiftBaseTime, emp?.workStartTime, emp?.workEndTime, settings);
  const schedEnd = shift.schedEnd;
  const isEvening = shift.shiftCode === 'EVENING';
  const breakMins = record.breakMinutes ?? (isEvening ? 0 : (emp?.breakMinutes ?? (settings?.defaultBreakMinutes ?? 60)));

  // Exact early departure minutes calculated with overnight support
  const earlyDepartureMinutes = calculateEarlyDepartureMinutes(schedEnd, clockOutTimeStr);

  const outMins = parseTimeToMinutes(clockOutTimeStr);
  let clockOutDate = new Date(`${record.workDate}T${clockOutTimeStr.padStart(5, '0')}:00Z`);
  // If departure time is after midnight (<= 6:00 AM / 360 mins), date belongs to next day
  if (outMins <= 360) {
    const nextDay = new Date(record.workDate);
    nextDay.setDate(nextDay.getDate() + 1);
    const nextDayStr = nextDay.toISOString().slice(0, 10);
    clockOutDate = new Date(`${nextDayStr}T${clockOutTimeStr.padStart(5, '0')}:00Z`);
  }

  // Recalculate worked minutes
  let workedMinutes = record.workedMinutes;
  if (record.clockIn) {
    const clockInMinutes = record.clockIn.getUTCHours() * 60 + record.clockIn.getUTCMinutes();
    let effectiveOutMins = outMins;
    if (outMins <= 360 && clockInMinutes > 360) {
      effectiveOutMins += 1440;
    }
    const duration = Math.max(0, effectiveOutMins - clockInMinutes);
    workedMinutes = Math.max(0, duration - breakMins);
  }

  const [updated] = await db.update(schema.attendance)
    .set({
      clockOut: clockOutDate,
      workedMinutes,
      earlyDeparture: earlyDepartureMinutes > 0,
      earlyDepartureMinutes,
      departureReason: departureReason || null,
      departureRecordedBy: actor.id,
      departureRecordedAt: new Date(),
      updatedBy: actor.id,
      updatedAt: new Date(),
    })
    .where(eq(schema.attendance.id, attendanceId))
    .returning();

  await logAuditEvent({
    actor,
    tableName: 'attendance',
    recordId: attendanceId,
    action: 'EARLY_DEPARTURE',
    metadata: {
      clockOutTime: clockOutTimeStr,
      earlyDepartureMinutes,
      departureReason,
    },
  });

  return updated;
}

export async function updateOvertimeHours(
  actor: UserSession,
  employeeId: string,
  workDate: string,
  otHours: number
) {
  const db = getDb();
  await assertNoApprovedLeave(employeeId, workDate);
  const locked = await isAttendanceLocked(employeeId, workDate);
  if (locked) {
    throw new Error(`لا يمكن تسجيل العمل الإضافي لأن كشف راتب هذه الفترة معتمد أو مدفوع مسبقاً.`);
  }

  if (otHours < 0 || otHours > 24) {
    throw new Error('عدد ساعات العمل الإضافي يجب أن يكون بين 0 و 24 ساعة.');
  }

  const [existing] = await db.select().from(schema.attendance).where(
    and(
      eq(schema.attendance.employeeId, employeeId),
      eq(schema.attendance.workDate, workDate)
    )
  );

  let result;
  if (existing) {
    const [updated] = await db.update(schema.attendance)
      .set({
        approvedOtHours: otHours.toFixed(2),
        updatedBy: actor.id,
        updatedAt: new Date(),
      })
      .where(eq(schema.attendance.id, existing.id))
      .returning();
    result = updated;
  } else {
    const [emp] = await db.select().from(schema.employees).where(eq(schema.employees.id, employeeId));
    const settings = await getSystemSettings();
    const schedStart = emp?.workStartTime || settings?.defaultWorkStartTime || '08:00:00';
    const schedEnd = emp?.workEndTime || settings?.defaultWorkEndTime || '17:00:00';

    const [inserted] = await db.insert(schema.attendance)
      .values({
        employeeId,
        workDate,
        scheduledIn: schedStart,
        clockIn: new Date(`${workDate}T${schedStart.slice(0, 5)}:00Z`),
        clockOut: new Date(`${workDate}T${schedEnd.slice(0, 5)}:00Z`),
        breakMinutes: 60,
        workedMinutes: 480,
        lateMinutes: 0,
        attendanceType: 'PRESENT',
        unpaidDays: '0.00',
        approvedOtHours: otHours.toFixed(2),
        status: 'DRAFT',
        createdBy: actor.id,
        updatedBy: actor.id,
      })
      .returning();
    result = inserted;
  }

  await logAuditEvent({
    actor,
    tableName: 'attendance',
    recordId: result.id,
    action: 'ATTENDANCE_OVERTIME_UPDATED',
    metadata: { employeeId, workDate, otHours },
  });

  return result;
}

export async function recordDailyPenalty(
  actor: UserSession,
  employeeId: string,
  workDate: string,
  amount: number,
  reason: string
) {
  const db = getDb();
  const locked = await isAttendanceLocked(employeeId, workDate);
  if (locked) {
    throw new Error(`لا يمكن تسجيل أو تعديل المخالفة لتاريخ (${workDate}) لأن كشف راتب هذه الفترة معتمد أو مدفوع مسبقاً.`);
  }

  if (amount < 0) {
    throw new Error('مبلغ المخالفة لا يمكن أن يكون سالباً.');
  }

  const [existing] = await db.select().from(schema.attendance).where(
    and(
      eq(schema.attendance.employeeId, employeeId),
      eq(schema.attendance.workDate, workDate)
    )
  );

  let result;
  if (existing) {
    const [updated] = await db.update(schema.attendance)
      .set({
        penaltyAmount: amount.toFixed(3),
        penaltyReason: reason || null,
        updatedBy: actor.id,
        updatedAt: new Date(),
      })
      .where(eq(schema.attendance.id, existing.id))
      .returning();
    result = updated;
  } else {
    const [emp] = await db.select().from(schema.employees).where(eq(schema.employees.id, employeeId));
    const settings = await getSystemSettings();
    const schedStart = emp?.workStartTime || settings?.defaultWorkStartTime || '08:00:00';

    const [inserted] = await db.insert(schema.attendance)
      .values({
        employeeId,
        workDate,
        scheduledIn: schedStart,
        attendanceType: 'PRESENT',
        penaltyAmount: amount.toFixed(3),
        penaltyReason: reason || null,
        status: 'DRAFT',
        createdBy: actor.id,
        updatedBy: actor.id,
      })
      .returning();
    result = inserted;
  }

  await logAuditEvent({
    actor,
    tableName: 'attendance',
    recordId: result.id,
    action: 'ATTENDANCE_RECORD_PENALTY',
    metadata: { employeeId, workDate, amount, reason },
  });

  return result;
}

export async function recordDeliveryAllowance(
  actor: UserSession,
  employeeId: string,
  workDate: string,
  amount: number,
  reason: string
) {
  const db = getDb();
  const locked = await isAttendanceLocked(employeeId, workDate);
  if (locked) {
    throw new Error(`لا يمكن تسجيل أو تعديل بدل التوصيل لتاريخ (${workDate}) لأن كشف راتب هذه الفترة معتمد أو مدفوع مسبقاً.`);
  }

  if (amount < 0) {
    throw new Error('مبلغ بدل التوصيل لا يمكن أن يكون سالباً.');
  }

  const [existing] = await db.select().from(schema.attendance).where(
    and(
      eq(schema.attendance.employeeId, employeeId),
      eq(schema.attendance.workDate, workDate)
    )
  );

  let result;
  if (existing) {
    const [updated] = await db.update(schema.attendance)
      .set({
        deliveryAllowance: amount.toFixed(3),
        deliveryReason: reason || null,
        updatedBy: actor.id,
        updatedAt: new Date(),
      })
      .where(eq(schema.attendance.id, existing.id))
      .returning();
    result = updated;
  } else {
    const [emp] = await db.select().from(schema.employees).where(eq(schema.employees.id, employeeId));
    const settings = await getSystemSettings();
    const schedStart = emp?.workStartTime || settings?.defaultWorkStartTime || '08:00:00';

    const [inserted] = await db.insert(schema.attendance)
      .values({
        employeeId,
        workDate,
        scheduledIn: schedStart,
        attendanceType: 'PRESENT',
        deliveryAllowance: amount.toFixed(3),
        deliveryReason: reason || null,
        status: 'DRAFT',
        createdBy: actor.id,
        updatedBy: actor.id,
      })
      .returning();
    result = inserted;
  }

  await logAuditEvent({
    actor,
    tableName: 'attendance',
    recordId: result.id,
    action: 'ATTENDANCE_RECORD_DELIVERY_ALLOWANCE',
    metadata: { employeeId, workDate, amount, reason },
  });

  return result;
}

export async function createOrUpdateAttendance(
  actor: UserSession,
  data: {
    id?: string;
    employeeId: string;
    workDate: string;
    scheduledIn?: string | null;
    clockIn?: Date | string | null;
    clockOut?: Date | string | null;
    breakMinutes?: number;
    workedMinutes?: number;
    lateMinutes?: number;
    earlyDeparture?: boolean;
    earlyDepartureMinutes?: number;
    departureReason?: string | null;
    attendanceType: AttendanceType;
    unpaidDays?: number;
    approvedOtHours?: number;
    leaveId?: string | null;
    notes?: string | null;
    status?: AttendanceStatus;
  }
) {
  const db = getDb();

  // 1. Employee verification
  const [emp] = await db.select().from(schema.employees).where(eq(schema.employees.id, data.employeeId));
  if (!emp) throw new Error('الموظف غير موجود');

  // WorkDate validation against employee tenure
  if (new Date(data.workDate) < new Date(emp.startDate)) {
    throw new Error(`تاريخ الحضور (${data.workDate}) لا يمكن أن يكون قبل تاريخ بداية عمل الموظف (${emp.startDate}).`);
  }
  if (emp.endDate && new Date(data.workDate) > new Date(emp.endDate)) {
    throw new Error(`تاريخ الحضور (${data.workDate}) لا يمكن أن يكون بعد تاريخ انتهاء خدمة الموظف (${emp.endDate}).`);
  }

  // 2. Check if locked by approved or paid payroll
  const locked = await isAttendanceLocked(data.employeeId, data.workDate);
  if (locked) {
    throw new Error(`لا يمكن تعديل سجل الحضور لهذا التاريخ (${data.workDate}) لأن كشف راتب هذه الفترة معتمد أو مدفوع مسبقاً.`);
  }

  // 3. Shift calculations and break validation
  const clockInDate = data.clockIn ? new Date(data.clockIn) : null;
  const clockOutDate = data.clockOut ? new Date(data.clockOut) : null;
  const breakMins = data.breakMinutes ?? 0;

  if (breakMins < 0) {
    throw new Error('مدة الاستراحة لا يمكن أن تكون سالبة');
  }

  const shift = calculateShift(
    clockInDate,
    clockOutDate,
    breakMins,
    data.scheduledIn,
    data.workDate
  );

  const workedMinutes = data.workedMinutes ?? (shift.workedMinutes ?? 0);
  const lateMinutes = data.lateMinutes ?? (shift.lateMinutes ?? 0);

  // 4. Overtime validations
  const otHours = data.approvedOtHours ?? 0;
  if (otHours < 0) {
    throw new Error('ساعات العمل الإضافي لا يمكن أن تكون سالبة');
  }
  if (otHours > 0 && data.attendanceType !== 'PRESENT') {
    throw new Error('يمكن تسجيل ساعات إضافية فقط عندما تكون حالة الحضور (حاضر).');
  }
  if (shift.workHours !== null && otHours > shift.workHours) {
    throw new Error(`ساعات العمل الإضافي المعتمدة (${otHours}) لا يمكن أن تتجاوز ساعات العمل الفعلية (${shift.workHours}).`);
  }

  // 5. Unpaid days validation
  const defaultUnpaid = (data.attendanceType === 'UNEXCUSED_ABSENCE' || data.attendanceType === 'ABSENT')
    ? 2
    : (data.attendanceType === 'EXCUSED_ABSENCE' || data.attendanceType === 'UNPAID_LEAVE')
    ? 1
    : 0;
  const unpaid = data.unpaidDays !== undefined ? data.unpaidDays : defaultUnpaid;

  if (unpaid < 0 || unpaid > 10) {
    throw new Error('أيام الغياب غير المدفوعة يجب أن تكون بين 0 و 10 أيام.');
  }
  if (unpaid > 0 && !['ABSENT', 'EXCUSED_ABSENCE', 'UNEXCUSED_ABSENCE', 'UNPAID_LEAVE'].includes(data.attendanceType)) {
    throw new Error('لا يمكن تسجيل أيام غير مدفوعة إلا في حالات الغياب أو الإجازة بدون راتب.');
  }

  // 6. Leave link validation
  if (!['PAID_LEAVE', 'UNPAID_LEAVE'].includes(data.attendanceType)) {
    await assertNoApprovedLeave(data.employeeId, data.workDate);
  }
  if (['PAID_LEAVE', 'UNPAID_LEAVE'].includes(data.attendanceType)) {
    if (!data.leaveId) {
      throw new Error('معرف الإجازة (LeaveID) مطلوب عند تسجيل حضور من نوع إجازة.');
    }
    const [leave] = await db.select().from(schema.leaveRequests).where(eq(schema.leaveRequests.id, data.leaveId));
    if (!leave) throw new Error('طلب الإجازة المرتبط غير موجود');
    if (leave.employeeId !== data.employeeId) throw new Error('طلب الإجازة لا يخص هذا الموظف');
    if (leave.status !== 'APPROVED') throw new Error('يجب أن يكون طلب الإجازة معتمداً');
    if (data.workDate < leave.startDate || data.workDate > leave.endDate) {
      throw new Error('تاريخ الحضور يقع خارج نطاق تواريخ طلب الإجازة المعتمد');
    }
  }

  // 7. Role & Approval verification
  let targetStatus: AttendanceStatus = data.status || 'DRAFT';
  if (targetStatus === 'APPROVED') {
    assertCanApproveAttendance(actor);
    if (data.attendanceType === 'PRESENT') {
      if (!clockInDate || !clockOutDate) {
        throw new Error('لتأكيد واعتماد حضور موظف (حاضر)، يجب تسجيل وقت الدخول والانصراف الفعلي.');
      }
    }
  } else {
    targetStatus = 'DRAFT';
  }

  // Check unique date constraint
  const existingRecords = await db.select().from(schema.attendance).where(
    and(
      eq(schema.attendance.employeeId, data.employeeId),
      eq(schema.attendance.workDate, data.workDate)
    )
  );

  if (existingRecords.length > 0 && (!data.id || existingRecords[0].id !== data.id)) {
    throw new Error('يوجد سجل حضور لهذا الموظف في هذا التاريخ مسبقاً.');
  }

  let result;
  if (data.id || existingRecords.length > 0) {
    const recordId = data.id || existingRecords[0].id;
    const [updated] = await db.update(schema.attendance)
      .set({
        scheduledIn: data.scheduledIn || null,
        clockIn: clockInDate,
        clockOut: clockOutDate,
        breakMinutes: breakMins,
        workedMinutes,
        lateMinutes,
        earlyDeparture: data.earlyDeparture ?? false,
        earlyDepartureMinutes: data.earlyDepartureMinutes ?? 0,
        departureReason: data.departureReason || null,
        attendanceType: data.attendanceType,
        unpaidDays: unpaid.toFixed(2),
        approvedOtHours: otHours.toFixed(2),
        status: targetStatus,
        leaveId: data.leaveId || null,
        notes: data.notes || null,
        updatedBy: actor.id,
        updatedAt: new Date(),
      })
      .where(eq(schema.attendance.id, recordId))
      .returning();
    result = updated;

    await logAuditEvent({
      actor,
      tableName: 'attendance',
      recordId,
      action: 'ATTENDANCE_CORRECTION',
      metadata: { changes: data },
    });
  } else {
    const [inserted] = await db.insert(schema.attendance)
      .values({
        employeeId: data.employeeId,
        workDate: data.workDate,
        scheduledIn: data.scheduledIn || null,
        clockIn: clockInDate,
        clockOut: clockOutDate,
        breakMinutes: breakMins,
        workedMinutes,
        lateMinutes,
        earlyDeparture: data.earlyDeparture ?? false,
        earlyDepartureMinutes: data.earlyDepartureMinutes ?? 0,
        departureReason: data.departureReason || null,
        attendanceType: data.attendanceType,
        unpaidDays: unpaid.toFixed(2),
        approvedOtHours: otHours.toFixed(2),
        status: targetStatus,
        leaveId: data.leaveId || null,
        notes: data.notes || null,
        createdBy: actor.id,
        updatedBy: actor.id,
      })
      .returning();
    result = inserted;
  }

  return result;
}

export async function approveAttendanceRecord(actor: UserSession, attendanceId: string) {
  assertCanApproveAttendance(actor);

  const db = getDb();
  const [record] = await db.select().from(schema.attendance).where(eq(schema.attendance.id, attendanceId));
  if (!record) {
    throw new Error('سجل الحضور غير موجود');
  }

  if (record.attendanceType === 'PRESENT' && (!record.clockIn || !record.clockOut)) {
    throw new Error('لا يمكن اعتماد سجل الحضور بدون وقت الدخول ووقت الخروج الفعليين.');
  }

  const [updated] = await db.update(schema.attendance)
    .set({
      status: 'APPROVED',
      updatedBy: actor.id,
      updatedAt: new Date(),
    })
    .where(eq(schema.attendance.id, attendanceId))
    .returning();

  await logAuditEvent({
    actor,
    tableName: 'attendance',
    recordId: attendanceId,
    action: 'APPROVE_ATTENDANCE',
    oldStatus: 'DRAFT',
    newStatus: 'APPROVED',
    metadata: { employeeId: record.employeeId, workDate: record.workDate },
  });

  return updated;
}

export async function bulkMarkPresentForDate(
  actor: UserSession,
  workDate: string,
  onlyUnmarked: boolean = true
): Promise<{ markedCount: number; skippedCount: number; total: number }> {
  const db = getDb();

  const activeEmployees = await db.select().from(schema.employees).where(
    and(
      eq(schema.employees.status, 'ACTIVE'),
      lte(schema.employees.startDate, workDate),
      sql`(${schema.employees.endDate} IS NULL OR ${schema.employees.endDate} >= ${workDate})`
    )
  );

  const existingRecords = await db.select().from(schema.attendance).where(
    eq(schema.attendance.workDate, workDate)
  );
  const existingMap = new Map(existingRecords.map((r: any) => [r.employeeId, r]));
  const lockedIds = await getLockedEmployeeIds(workDate);

  let markedCount = 0;
  let skippedCount = 0;

  for (const emp of activeEmployees) {
    if (lockedIds.has(emp.id)) {
      skippedCount++;
      continue;
    }

    const existing = existingMap.get(emp.id);
    if (await hasApprovedLeave(emp.id, workDate)) {
      skippedCount++;
      continue;
    }
    if (onlyUnmarked && existing) {
      continue;
    }

    await markPresent(actor, emp.id, workDate);
    markedCount++;
  }

  await logAuditEvent({
    actor,
    tableName: 'attendance',
    recordId: workDate,
    action: 'ATTENDANCE_BULK_MARK_PRESENT',
    metadata: { workDate, onlyUnmarked, markedCount, skippedCount, total: activeEmployees.length },
  });

  return { markedCount, skippedCount, total: activeEmployees.length };
}

export async function approveAllDailyAttendance(
  actor: UserSession,
  workDate: string
): Promise<{ approvedCount: number }> {
  assertCanApproveAttendance(actor);

  const db = getDb();
  const records = await db.select().from(schema.attendance).where(
    and(
      eq(schema.attendance.workDate, workDate),
      eq(schema.attendance.status, 'DRAFT')
    )
  );

  let approvedCount = 0;
  for (const record of records) {
    if (record.attendanceType === 'PRESENT' && (!record.clockIn || !record.clockOut)) {
      continue;
    }

    await db.update(schema.attendance)
      .set({
        status: 'APPROVED',
        updatedBy: actor.id,
        updatedAt: new Date(),
      })
      .where(eq(schema.attendance.id, record.id));

    approvedCount++;
  }

  await logAuditEvent({
    actor,
    tableName: 'attendance',
    recordId: workDate,
    action: 'ATTENDANCE_APPROVE_ALL_DAILY',
    metadata: { workDate, approvedCount, totalDrafts: records.length },
  });

  return { approvedCount };
}

