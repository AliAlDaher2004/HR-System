import { getDb, schema } from '../../db';
import { and, eq, gte, lte, sql } from 'drizzle-orm';
import { UserSession, requireRole } from '../auth/rbac';
import { logAuditEvent } from '../auth/audit';
import { LEAVE_LABELS } from '../utils/leave';
import { refreshPayrollDraft } from './payroll-service';

type LeaveType = 'ANNUAL' | 'SICK';
const round = (value: number) => Math.round(value * 100) / 100;
const paidUsage = sql`COALESCE(paid_days, CASE WHEN paid THEN charge_days ELSE 0 END)`;

function validateYear(year: number) {
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new Error('سنة الرصيد غير صالحة.');
}
function dateRange(start: string, end: string): string[] {
  for (const date of [start, end]) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
        new Date(date).toISOString().slice(0, 10) !== date) throw new Error('تاريخ الإجازة غير صالح.');
  }
  if (end < start || start.slice(0, 4) !== end.slice(0, 4)) throw new Error('تواريخ الإجازة يجب أن تكون مرتبة وضمن السنة نفسها.');
  const dates: string[] = [];
  for (const d = new Date(start + 'T12:00:00Z'); d.toISOString().slice(0, 10) <= end; d.setUTCDate(d.getUTCDate() + 1)) dates.push(d.toISOString().slice(0, 10));
  return dates;
}
async function lockEmployee(tx: any, employeeId: string, start?: string, end?: string) {
  const [employee] = await tx.select().from(schema.employees).where(eq(schema.employees.id, employeeId)).for('update');
  if (!employee) throw new Error('الموظف غير موجود.');
  if (start && (start < employee.startDate || (employee.endDate && (end || start) > employee.endDate))) throw new Error('تواريخ الإجازة يجب أن تقع ضمن فترة خدمة الموظف.');
  return employee;
}
async function assertUnlocked(tx: any, employeeId: string, start: string, end: string) {
  const records = await tx.select({ id: schema.payroll.id }).from(schema.payroll).where(and(
    eq(schema.payroll.employeeId, employeeId), lte(schema.payroll.periodStart, end),
    gte(schema.payroll.periodEnd, start), sql`${schema.payroll.status} IN ('APPROVED', 'PAID')`));
  if (records.length) throw new Error('لا يمكن تعديل الإجازة: راتب هذه الفترة معتمد أو مدفوع.');
}
async function ensureBalance(tx: any, employeeId: string, year: number, type: LeaveType) {
  await tx.insert(schema.leaveBalances).values({ employeeId, year, leaveType: type,
    openingDays: '0.00', grantedDays: '0.00', adjustmentDays: '0.00' }).onConflictDoNothing();
  const [balance] = await tx.select().from(schema.leaveBalances).where(and(eq(schema.leaveBalances.employeeId, employeeId),
    eq(schema.leaveBalances.year, year), eq(schema.leaveBalances.leaveType, type)));
  return balance;
}
async function recordedBalance(tx: any, employeeId: string, year: number, type: LeaveType) {
  const [balance] = await tx.select().from(schema.leaveBalances).where(and(eq(schema.leaveBalances.employeeId, employeeId),
    eq(schema.leaveBalances.year, year), eq(schema.leaveBalances.leaveType, type)));
  if (!balance) throw new Error(`أدخل الرصيد المتبقي من ${LEAVE_LABELS[type]} لسنة ${year} أولًا من شاشة الإجازات، ولو كان صفرًا.`);
  return balance;
}
async function usedDays(tx: any, balanceId: string) {
  const [result] = await tx.select({ used: sql`COALESCE(SUM(${paidUsage}), 0)` }).from(schema.leaveRequests)
    .where(and(eq(schema.leaveRequests.balanceId, balanceId), eq(schema.leaveRequests.status, 'APPROVED')));
  return Number(result.used);
}
async function coverage(tx: any, balance: any, days: number) {
  if (!balance) return 0;
  const remaining = Math.max(0, round(Number(balance.openingDays) + Number(balance.grantedDays) + Number(balance.adjustmentDays) - await usedDays(tx, balance.id)));
  if (balance.leaveType !== 'SICK' && remaining < days) throw new Error(`رصيد ${LEAVE_LABELS[balance.leaveType] || 'الإجازة'} المتبقي (${remaining} يوم) غير كافٍ.`);
  return round(Math.min(days, remaining));
}
function enrichBalance(balance: any, used: number) {
  const total = round(Number(balance.openingDays) + Number(balance.grantedDays) + Number(balance.adjustmentDays));
  return { ...balance, leaveTypeLabel: LEAVE_LABELS[balance.leaveType] || 'إجازة أخرى', usedDays: used.toFixed(2),
    totalEntitled: total.toFixed(2), remainingDays: Math.max(0, round(total - used)).toFixed(2) };
}
export async function getLeaveBalances(employeeId: string, year = new Date().getFullYear()) {
  validateYear(year);
  const db = getDb();
  const balances = await db.select().from(schema.leaveBalances).where(and(eq(schema.leaveBalances.employeeId, employeeId), eq(schema.leaveBalances.year, year)));
  // Reading a profile never grants assumed entitlements or changes balances.
  for (const type of ['ANNUAL', 'SICK']) if (!balances.some((b: any) => b.leaveType === type)) balances.push({
    id: null, employeeId, year, leaveType: type, openingDays: '0.00', grantedDays: '0.00', adjustmentDays: '0.00' });
  return Promise.all(balances.map(async (b: any) => enrichBalance(b, b.id ? await usedDays(db, b.id) : 0)));
}
export async function getYearLeaveBalances(actor: UserSession, year: number) {
  requireRole(actor, ['ADMIN', 'HR']); validateYear(year);
  const db = getDb();
  const [employees, balances, usages] = await Promise.all([
    db.select({ id: schema.employees.id, name: schema.employees.name, employeeNo: schema.employees.employeeNo, department: schema.employees.department })
      .from(schema.employees).where(eq(schema.employees.status, 'ACTIVE')).orderBy(schema.employees.employeeNo),
    db.select().from(schema.leaveBalances).where(eq(schema.leaveBalances.year, year)),
    db.select({ balanceId: schema.leaveRequests.balanceId, used: sql`SUM(${paidUsage})` }).from(schema.leaveRequests)
      .where(eq(schema.leaveRequests.status, 'APPROVED')).groupBy(schema.leaveRequests.balanceId),
  ]);
  const usageMap = new Map(usages.map((r: any) => [r.balanceId, Number(r.used)]));
  return employees.map((employee: any) => {
    const result: any = { ...employee };
    for (const [key, type] of [['annual', 'ANNUAL'], ['sick', 'SICK']]) {
      const b = balances.find((item: any) => item.employeeId === employee.id && item.leaveType === type);
      result[key] = b ? enrichBalance(b, Number(usageMap.get(b.id) || 0)) : { id: null, remainingDays: '0.00', usedDays: '0.00', totalEntitled: '0.00' };
    }
    return result;
  });
}
export async function saveRemainingLeaveBalances(actor: UserSession, year: number, items: Array<{ employeeId: string; annual?: number; sick?: number }>) {
  requireRole(actor, ['ADMIN', 'HR']); validateYear(year);
  if (!items.length || items.length > 1000 || new Set(items.map(i => i.employeeId)).size !== items.length) throw new Error('قائمة الأرصدة فارغة أو تحتوي على موظفين مكررين.');
  for (const item of items) for (const value of [item.annual, item.sick]) if (value !== undefined &&
    (!Number.isFinite(value) || value < 0 || value > 999 || round(value) !== value)) throw new Error('الرصيد يجب أن يكون رقمًا غير سالب وبحد أقصى منزلتين عشريتين.');
  await getDb().transaction(async (tx: any) => {
    for (const item of [...items].sort((a, b) => a.employeeId.localeCompare(b.employeeId))) {
      await lockEmployee(tx, item.employeeId);
      for (const [key, type] of [['annual', 'ANNUAL'], ['sick', 'SICK']] as const) {
        const remaining = item[key]; if (remaining === undefined) continue;
        const balance = await ensureBalance(tx, item.employeeId, year, type);
        const used = await usedDays(tx, balance.id);
        // Input is current remaining; previously recorded leave must not be charged twice.
        const adjustment = round(remaining + used - Number(balance.openingDays) - Number(balance.grantedDays));
        await tx.update(schema.leaveBalances).set({ adjustmentDays: adjustment.toFixed(2) }).where(eq(schema.leaveBalances.id, balance.id));
        await logAuditEvent({ actor, tableName: 'leave_balances', recordId: balance.id, action: 'SET_REMAINING_LEAVE_BALANCE',
          metadata: { year, leaveType: type, remaining, usedBeforeEntry: used, previousAdjustment: balance.adjustmentDays, adjustment } }, tx);
      }
    }
  });
  return { savedCount: items.length };
}
async function overlaps(tx: any, employeeId: string, start: string, end: string) {
  return tx.select().from(schema.leaveRequests).where(and(eq(schema.leaveRequests.employeeId, employeeId), lte(schema.leaveRequests.startDate, end),
    gte(schema.leaveRequests.endDate, start), sql`${schema.leaveRequests.status} IN ('PENDING', 'APPROVED')`));
}
async function resolveBalance(tx: any, employeeId: string, year: number, data: { balanceId?: string | null; leaveType?: LeaveType; paid: boolean }) {
  if (data.leaveType) {
    if (!['ANNUAL', 'SICK'].includes(data.leaveType)) throw new Error('نوع الإجازة غير صالح.');
    return recordedBalance(tx, employeeId, year, data.leaveType);
  }
  if (data.balanceId) {
    const [balance] = await tx.select().from(schema.leaveBalances).where(eq(schema.leaveBalances.id, data.balanceId));
    if (!balance || balance.employeeId !== employeeId || balance.year !== year) throw new Error('رصيد الإجازة لا يخص الموظف أو السنة المحددة.');
    return balance;
  }
  if (data.paid) throw new Error('اختر نوع الإجازة المدفوعة ورصيدها أولًا.');
  return null;
}
export async function createLeaveRequest(actor: UserSession, data: { employeeId: string; balanceId?: string | null; leaveType?: LeaveType;
  startDate: string; endDate: string; chargeDays: number; paid: boolean; reason?: string; attachment?: string }) {
  requireRole(actor, ['ADMIN', 'HR']);
  const dates = dateRange(data.startDate, data.endDate);
  if (!Number.isFinite(data.chargeDays) || data.chargeDays <= 0 || data.chargeDays > dates.length || round(data.chargeDays) !== data.chargeDays) throw new Error('الأيام المحتسبة يجب أن تكون موجبة ولا تتجاوز مدة الإجازة.');
  return getDb().transaction(async (tx: any) => {
    await lockEmployee(tx, data.employeeId, data.startDate, data.endDate); await assertUnlocked(tx, data.employeeId, data.startDate, data.endDate);
    if ((await overlaps(tx, data.employeeId, data.startDate, data.endDate)).length) throw new Error('يوجد طلب إجازة متعارض في الفترة نفسها.');
    const balance = await resolveBalance(tx, data.employeeId, Number(data.startDate.slice(0, 4)), data);
    const paidDays = balance ? await coverage(tx, balance, data.chargeDays) : 0;
    const [request] = await tx.insert(schema.leaveRequests).values({ employeeId: data.employeeId, balanceId: balance?.id || null,
      startDate: data.startDate, endDate: data.endDate, reason: data.reason || null, attachment: data.attachment || null,
      chargeDays: data.chargeDays.toFixed(2), paid: paidDays > 0, paidDays: paidDays.toFixed(2), source: 'REQUEST', status: 'PENDING' }).returning();
    await logAuditEvent({ actor, tableName: 'leave_requests', recordId: request.id, action: 'CREATE_LEAVE_REQUEST',
      newStatus: 'PENDING', metadata: { paidDays, chargeDays: data.chargeDays } }, tx);
    return request;
  });
}
async function writeAttendance(tx: any, actor: UserSession, request: any, paidDays: number) {
  const dates = dateRange(request.startDate, request.endDate);
  const workDates = dates.filter(date => new Date(date + 'T12:00:00Z').getUTCDay() !== 5);
  const chargeDates = Number(request.chargeDays) <= workDates.length ? workDates : dates;
  let remainingCharge = Number(request.chargeDays), remainingPaid = paidDays;
  for (const date of chargeDates) {
    if (remainingCharge <= 0) break;
    const charge = Math.min(1, remainingCharge), paid = round(Math.min(charge, remainingPaid)), unpaid = round(charge - paid);
    const [existing] = await tx.select().from(schema.attendance).where(and(eq(schema.attendance.employeeId, request.employeeId), eq(schema.attendance.workDate, date)));
    if (existing?.leaveId && existing.leaveId !== request.id) throw new Error('سجل الحضور مرتبط بإجازة أخرى؛ راجعها أولًا.');
    const values = { employeeId: request.employeeId, workDate: date, leaveId: request.id, attendanceType: unpaid > 0 ? 'UNPAID_LEAVE' : 'PAID_LEAVE',
      unpaidDays: unpaid.toFixed(2), paidLeaveDays: paid.toFixed(2), clockIn: null, clockOut: null, breakMinutes: 0, workedMinutes: 0, lateMinutes: 0,
      earlyDeparture: false, earlyDepartureMinutes: 0, departureReason: null, approvedOtHours: '0.00', status: 'DRAFT', updatedBy: actor.id,
      updatedAt: new Date(), notes: request.reason || null };
    await tx.insert(schema.attendance).values({ ...values, createdBy: actor.id })
      .onConflictDoUpdate({ target: [schema.attendance.employeeId, schema.attendance.workDate], set: values });
    await logAuditEvent({ actor, tableName: 'attendance', recordId: existing?.id || request.id, action: 'ATTENDANCE_LEAVE',
      metadata: { workDate: date, leaveId: request.id, paidDays: paid, unpaidDays: unpaid, previousAttendance: existing || null } }, tx);
    remainingCharge = round(remainingCharge - charge); remainingPaid = round(remainingPaid - paid);
  }
}
async function refreshDrafts(actor: UserSession, employeeId: string, start: string, end: string) {
  const drafts = await getDb().select({ id: schema.payroll.id }).from(schema.payroll).where(and(eq(schema.payroll.employeeId, employeeId),
    eq(schema.payroll.status, 'DRAFT'), lte(schema.payroll.periodStart, end), gte(schema.payroll.periodEnd, start)));
  for (const draft of drafts) await refreshPayrollDraft(actor, draft.id);
}
export async function approveLeaveRequest(actor: UserSession, leaveId: string) {
  requireRole(actor, ['ADMIN', 'HR']);
  const request = await getDb().transaction(async (tx: any) => {
    const [initial] = await tx.select().from(schema.leaveRequests).where(eq(schema.leaveRequests.id, leaveId));
    if (!initial) throw new Error('طلب الإجازة غير موجود.');
    await lockEmployee(tx, initial.employeeId, initial.startDate, initial.endDate);
    const [req] = await tx.select().from(schema.leaveRequests).where(eq(schema.leaveRequests.id, leaveId));
    if (req.status !== 'PENDING') throw new Error('الاعتماد متاح فقط لطلب إجازة معلق.');
    await assertUnlocked(tx, req.employeeId, req.startDate, req.endDate);
    const [balance] = req.balanceId ? await tx.select().from(schema.leaveBalances).where(eq(schema.leaveBalances.id, req.balanceId)) : [];
    const paidDays = balance ? await coverage(tx, balance, Number(req.chargeDays)) : 0;
    await writeAttendance(tx, actor, req, paidDays);
    const [updated] = await tx.update(schema.leaveRequests).set({ status: 'APPROVED', paid: paidDays > 0, paidDays: paidDays.toFixed(2),
      approvedBy: actor.id, approvedAt: new Date(), updatedBy: actor.id }).where(eq(schema.leaveRequests.id, leaveId)).returning();
    await logAuditEvent({ actor, tableName: 'leave_requests', recordId: leaveId, action: 'APPROVE_LEAVE', oldStatus: 'PENDING',
      newStatus: 'APPROVED', metadata: { paidDays, unpaidDays: round(Number(req.chargeDays) - paidDays) } }, tx);
    return updated;
  });
  await refreshDrafts(actor, request.employeeId, request.startDate, request.endDate); return request;
}
async function cancelInTransaction(tx: any, actor: UserSession, req: any) {
  await assertUnlocked(tx, req.employeeId, req.startDate, req.endDate);
  await tx.delete(schema.attendance).where(eq(schema.attendance.leaveId, req.id));
  await tx.update(schema.leaveRequests).set({ status: 'CANCELLED', updatedBy: actor.id }).where(eq(schema.leaveRequests.id, req.id));
  await logAuditEvent({ actor, tableName: 'leave_requests', recordId: req.id, action: 'CANCEL_LEAVE', oldStatus: req.status, newStatus: 'CANCELLED',
    metadata: { restoredPaidDays: req.paidDays ?? (req.paid ? req.chargeDays : '0') } }, tx);
}
export async function recordAttendanceLeave(actor: UserSession, employeeId: string, workDate: string, type: LeaveType) {
  requireRole(actor, ['ADMIN', 'HR']); dateRange(workDate, workDate);
  if (!['ANNUAL', 'SICK'].includes(type)) throw new Error('نوع الإجازة غير صالح.');
  const request = await getDb().transaction(async (tx: any) => {
    await lockEmployee(tx, employeeId, workDate, workDate); await assertUnlocked(tx, employeeId, workDate, workDate);
    for (const existing of await overlaps(tx, employeeId, workDate, workDate)) {
      const [oldBalance] = existing.balanceId ? await tx.select().from(schema.leaveBalances).where(eq(schema.leaveBalances.id, existing.balanceId)) : [];
      if (existing.source === 'ATTENDANCE' && existing.startDate === workDate && existing.endDate === workDate) {
        if (oldBalance?.leaveType === type && existing.status === 'APPROVED') return existing;
        await cancelInTransaction(tx, actor, existing);
      } else throw new Error('يوجد طلب إجازة لهذا اليوم؛ راجعه من شاشة الإجازات أولًا.');
    }
    const balance = await recordedBalance(tx, employeeId, Number(workDate.slice(0, 4)), type);
    const paidDays = await coverage(tx, balance, 1);
    const [created] = await tx.insert(schema.leaveRequests).values({ employeeId, balanceId: balance.id, startDate: workDate, endDate: workDate,
      chargeDays: '1.00', paid: paidDays > 0, paidDays: paidDays.toFixed(2), source: 'ATTENDANCE', status: 'APPROVED',
      reason: LEAVE_LABELS[type], approvedBy: actor.id, approvedAt: new Date(), updatedBy: actor.id }).returning();
    await writeAttendance(tx, actor, created, paidDays);
    await logAuditEvent({ actor, tableName: 'leave_requests', recordId: created.id, action: 'RECORD_ATTENDANCE_LEAVE', newStatus: 'APPROVED',
      metadata: { leaveType: type, paidDays, unpaidDays: round(1 - paidDays) } }, tx);
    return created;
  });
  await refreshDrafts(actor, employeeId, workDate, workDate);
  const balance = (await getLeaveBalances(employeeId, Number(workDate.slice(0, 4)))).find((b: any) => b.leaveType === type);
  const paidDays = Number(request.paidDays ?? (request.paid ? request.chargeDays : 0));
  return { leaveId: request.id, paidDays, unpaidDays: round(1 - paidDays), remainingDays: Number(balance?.remainingDays || 0) };
}
export async function cancelLeaveRequest(actor: UserSession, leaveId: string) {
  requireRole(actor, ['ADMIN', 'HR']);
  const request = await getDb().transaction(async (tx: any) => {
    const [initial] = await tx.select().from(schema.leaveRequests).where(eq(schema.leaveRequests.id, leaveId));
    if (!initial) throw new Error('طلب الإجازة غير موجود.');
    await lockEmployee(tx, initial.employeeId);
    const [req] = await tx.select().from(schema.leaveRequests).where(eq(schema.leaveRequests.id, leaveId));
    if (req.status === 'CANCELLED') return req;
    if (!['PENDING', 'APPROVED'].includes(req.status)) throw new Error('لا يمكن إلغاء هذا الطلب.');
    await cancelInTransaction(tx, actor, req); return req;
  });
  await refreshDrafts(actor, request.employeeId, request.startDate, request.endDate);
}
export async function rejectLeaveRequest(actor: UserSession, leaveId: string, reason?: string) {
  requireRole(actor, ['ADMIN', 'HR']);
  return getDb().transaction(async (tx: any) => {
    const [req] = await tx.select().from(schema.leaveRequests).where(eq(schema.leaveRequests.id, leaveId));
    if (!req) throw new Error('طلب الإجازة غير موجود.');
    await lockEmployee(tx, req.employeeId);
    const [updated] = await tx.update(schema.leaveRequests).set({ status: 'REJECTED', updatedBy: actor.id })
      .where(and(eq(schema.leaveRequests.id, leaveId), eq(schema.leaveRequests.status, 'PENDING'))).returning();
    if (!updated) throw new Error('الرفض متاح فقط للطلبات المعلقة.');
    await logAuditEvent({ actor, tableName: 'leave_requests', recordId: leaveId, action: 'REJECT_LEAVE', oldStatus: 'PENDING', newStatus: 'REJECTED', metadata: { reason } }, tx);
    return updated;
  });
}
export async function hasApprovedLeave(employeeId: string, workDate: string) {
  const matches = await getDb().select({ id: schema.leaveRequests.id }).from(schema.leaveRequests).where(and(eq(schema.leaveRequests.employeeId, employeeId),
    eq(schema.leaveRequests.status, 'APPROVED'), lte(schema.leaveRequests.startDate, workDate), gte(schema.leaveRequests.endDate, workDate)));
  return matches.length > 0;
}
export async function assertNoApprovedLeave(employeeId: string, workDate: string) {
  if (await hasApprovedLeave(employeeId, workDate)) throw new Error('هذا اليوم مسجل إجازة معتمدة؛ ألغِ الإجازة أولًا لتغيير الحضور وإعادة الرصيد.');
}
