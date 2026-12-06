import { beforeAll, describe, expect, it } from 'vitest';
import { getDb, getPglite, schema } from '../src/db';
import { runMigrations } from '../src/db/migrate';
import { getDailyAttendanceSheet, getMonthlyAttendancePrintSheets } from '../src/lib/services/attendance-service';
import { monthPeriod } from '../src/lib/utils/month-period';
import type { UserSession } from '../src/lib/auth/rbac';

const admin: UserSession = { id: '85111111-1111-1111-1111-111111111111', email: 'month-print@test.invalid', fullName: 'Synthetic admin', role: 'ADMIN', active: true };
const db = getDb();
const employees: Record<string, any> = {};
beforeAll(async () => {
  await runMigrations(getPglite());
  await db.insert(schema.users).values(admin);
  await db.insert(schema.settings).values({ companyName: 'Synthetic attendance report', defaultWorkStartTime: '08:00:00', defaultWorkEndTime: '17:00:00' });
  for (const [key, extra] of Object.entries({ active: {}, blank: {}, october: { endDate: '2026-10-31', status: 'TERMINATED' },
    terminated: { endDate: '2026-11-10', status: 'TERMINATED' }, newHire: { startDate: '2026-11-15' },
    evening: { department: 'Evening', workStartTime: '17:00:00', workEndTime: '01:00:00' } })) {
    [employees[key]] = await db.insert(schema.employees).values({ employeeNo: key, name: 'اسم موظف تجريبي طويل كامل ' + key,
      department: 'Production', jobTitle: 'Test', startDate: '2026-01-01', ...extra } as any).returning();
  }
  await db.insert(schema.attendance).values([
    { employeeId: employees.active.id, workDate: '2026-11-01', attendanceType: 'PRESENT', scheduledIn: '08:00:00',
      clockIn: new Date('2026-11-01T08:00:00Z'), clockOut: new Date('2026-11-01T17:00:00Z'), status: 'APPROVED', workedMinutes: 480 },
    { employeeId: employees.terminated.id, workDate: '2026-11-12', attendanceType: 'PRESENT', scheduledIn: '08:00:00' },
    { employeeId: employees.evening.id, workDate: '2026-11-02', attendanceType: 'PRESENT', scheduledIn: '08:00:00' },
  ]);
  const [balance] = await db.insert(schema.leaveBalances).values({ employeeId: employees.active.id, year: 2026, leaveType: 'SICK', openingDays: '2' }).returning();
  const [leave] = await db.insert(schema.leaveRequests).values({ employeeId: employees.active.id, balanceId: balance.id,
    startDate: '2026-11-03', endDate: '2026-11-03', chargeDays: '1', paid: true, paidDays: '1', status: 'APPROVED' }).returning();
  await db.insert(schema.attendance).values({ employeeId: employees.active.id, workDate: '2026-11-03', attendanceType: 'PAID_LEAVE', leaveId: leave.id });
  await db.insert(schema.payroll).values({ employeeId: employees.active.id, periodStart: '2026-11-01', periodEnd: '2026-11-30', status: 'APPROVED', netPay: '300.000' });
});

describe('Monthly attendance print calendar', () => {
  it.each([['2026-11', 30], ['2026-12', 31], ['2026-02', 28], ['2024-02', 29]])('includes every day of %s exactly once', (month, count) => {
    const period = monthPeriod(month);
    expect(period.dates).toHaveLength(count);
    expect(new Set(period.dates).size).toBe(count);
    expect(period.startDate).toBe(month + '-01');
    expect(period.endDate).toBe(month + '-' + count);
  });
  it.each(['2026-13', '2026-00', '2026-1', 'month', '0000-11'])('rejects invalid period %s', month => {
    expect(() => monthPeriod(month)).toThrow('شهرًا صحيحًا');
  });
});

describe('Monthly report matches daily attendance without changing records', () => {
  it('preserves service dates, recorded exceptions, leave types and the exact daily ordering', async () => {
    const before = await db.select().from(schema.attendance);
    const payrollBefore = await db.select().from(schema.payroll);
    const report = await getMonthlyAttendancePrintSheets(admin, '2026-11');
    expect(report.days).toHaveLength(30);
    const comparable = (row: any) => ({ employee: row.employee, attendance: row.attendance, leaveType: row.leaveType,
      scheduledIn: row.scheduledIn, scheduledOut: row.scheduledOut, isMarked: row.isMarked, attendanceType: row.attendanceType });
    for (const day of report.days) {
      const daily = await getDailyAttendanceSheet(admin, day.workDate);
      expect(day.rows.map(comparable)).toEqual(daily.map(comparable));
    }
    const ids = (date: string) => report.days.find(day => day.workDate === date)!.rows.map(row => row.employee.id);
    expect(ids('2026-11-01')).not.toContain(employees.october.id);
    expect(ids('2026-11-10')).toContain(employees.terminated.id);
    expect(ids('2026-11-11')).not.toContain(employees.terminated.id);
    expect(ids('2026-11-12')).toContain(employees.terminated.id);
    expect(ids('2026-11-14')).not.toContain(employees.newHire.id);
    expect(ids('2026-11-15')).toContain(employees.newHire.id);
    expect(report.days[2].rows.find(row => row.employee.id === employees.active.id)?.leaveType).toBe('SICK');
    expect(report.days[0].rows.find(row => row.employee.id === employees.blank.id)?.attendanceType).toBeNull();
    expect(await db.select().from(schema.attendance)).toEqual(before);
    expect(await db.select().from(schema.payroll)).toEqual(payrollBefore);
  });
  it('filters by the recorded shift for each date, with department filtering', async () => {
    const evening = await getMonthlyAttendancePrintSheets(admin, '2026-11', { shift: 'EVENING' });
    expect(evening.days[0].rows.map(row => row.employee.id)).toEqual([employees.evening.id]);
    expect(evening.days[1].rows).toHaveLength(0); // Actual scheduled shift overrides the employee default
    const department = await getMonthlyAttendancePrintSheets(admin, '2026-11', { department: 'Evening' });
    expect(department.days[1].rows.map(row => row.employee.id)).toEqual([employees.evening.id]);
  });
});
