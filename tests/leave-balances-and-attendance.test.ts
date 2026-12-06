import { beforeAll, describe, expect, it } from 'vitest';
import { eq, and } from 'drizzle-orm';
import { getDb, getPglite, schema } from '../src/db';
import { runMigrations } from '../src/db/migrate';
import { getLeaveBalances, saveRemainingLeaveBalances, recordAttendanceLeave, cancelLeaveRequest,
  createLeaveRequest, approveLeaveRequest, getLeaveRequests } from '../src/lib/services/leave-service';
import { markAbsent, markPresent, bulkMarkPresentForDate, getDailyAttendanceSheet } from '../src/lib/services/attendance-service';
import { createPayrollDraft, getPayrollById } from '../src/lib/services/payroll-service';
import { UserSession } from '../src/lib/auth/rbac';
import { parseLeaveNumber } from '../src/lib/utils/leave';
import { attendanceRowView } from '../src/lib/utils/attendance-view';

const admin: UserSession = { id: 'a1111111-1111-1111-1111-111111111111', email: 'leave-admin@test.invalid', fullName: 'Leave Admin', role: 'ADMIN', active: true };
const hr: UserSession = { ...admin, id: 'a2222222-2222-2222-2222-222222222222', email: 'leave-hr@test.invalid', fullName: 'Leave HR', role: 'HR' };
const supervisor: UserSession = { ...admin, role: 'SUPERVISOR' };
let sequence = 0;

async function employee(type: 'PERMANENT' | 'DAILY_WORKER' = 'PERMANENT') {
  const db = getDb();
  const [emp] = await db.insert(schema.employees).values({ employeeNo: `LEAVE-${++sequence}`, name: `Leave Fixture ${sequence}`,
    department: 'Test', jobTitle: 'Fixture', startDate: '2026-01-01', employmentType: type, dailyRate: type === 'DAILY_WORKER' ? '20.000' : null }).returning();
  if (type === 'PERMANENT') await db.insert(schema.contracts).values({ employeeId: emp.id, startDate: '2026-01-01',
    monthlyBasic: '300.000', monthlyAllowances: '30.000', unpaidDayRate: '10.000', otRate: '2.500' });
  return emp;
}
async function balance(id: string, type = 'SICK') {
  return (await getLeaveBalances(id, 2026)).find((b: any) => b.leaveType === type)!;
}
async function attendance(id: string, date = '2026-11-23') {
  return (await getDb().select().from(schema.attendance).where(and(eq(schema.attendance.employeeId, id), eq(schema.attendance.workDate, date))))[0];
}

describe('Leave balances and paid absence integration', () => {
  beforeAll(async () => {
    await runMigrations(getPglite());
    await getDb().insert(schema.users).values([admin, hr]);
    await getDb().insert(schema.settings).values({ companyName: 'Leave Review Fixtures', payrollPolicyConfirmed: true });
  });

  it('shows zero until actual remaining balances are entered, without writing assumed entitlements', async () => {
    const emp = await employee();
    expect((await balance(emp.id)).remainingDays).toBe('0.00');
    expect(await getDb().select().from(schema.leaveBalances).where(eq(schema.leaveBalances.employeeId, emp.id))).toHaveLength(0);
    await expect(recordAttendanceLeave(admin, emp.id, '2026-11-23', 'SICK')).rejects.toThrow('أدخل الرصيد');
  });

  it('imports annual and sick remaining independently and does not subtract historical leave twice', async () => {
    const emp = await employee();
    await saveRemainingLeaveBalances(admin, 2026, [{ employeeId: emp.id, annual: 8, sick: 5 }]);
    await recordAttendanceLeave(hr, emp.id, '2026-11-23', 'SICK');
    expect((await balance(emp.id)).remainingDays).toBe('4.00');
    await saveRemainingLeaveBalances(hr, 2026, [{ employeeId: emp.id, sick: 7 }]);
    expect((await balance(emp.id)).remainingDays).toBe('7.00');
    expect((await balance(emp.id, 'ANNUAL')).remainingDays).toBe('8.00');
    await saveRemainingLeaveBalances(hr, 2026, [{ employeeId: emp.id, sick: 7 }]);
    expect((await balance(emp.id)).remainingDays).toBe('7.00');
  });

  it('records sick absence without salary, lateness or allowance deductions when covered', async () => {
    const emp = await employee();
    await saveRemainingLeaveBalances(admin, 2026, [{ employeeId: emp.id, sick: 2 }]);
    await markAbsent(admin, emp.id, '2026-11-23');
    const draft = await createPayrollDraft(admin, { employeeId: emp.id, year: 2026, month: 11 });
    expect(Number(draft.unpaidDays)).toBe(2);
    const result = await recordAttendanceLeave(hr, emp.id, '2026-11-23', 'SICK');
    expect(result).toMatchObject({ paidDays: 1, unpaidDays: 0, remainingDays: 1 });
    const row = await attendance(emp.id);
    expect(row.attendanceType).toBe('PAID_LEAVE');
    expect(row.workedMinutes).toBe(0);
    expect(Number(row.unpaidDays)).toBe(0);
    const updated = await getPayrollById(admin, draft.id);
    expect(Number(updated.unpaidDays)).toBe(0);
    expect(Number(updated.allowancesEarned)).toBe(30);
    expect(Number(updated.basicEarned)).toBe(300); // Contract basic stays fixed
    expect(Number(updated.attendanceEarnings)).toBe(10); // One paid sick day, no actual attendance
    expect(Number(updated.netPreview)).toBe(40);
  });

  it('records an exhausted sick balance as one unpaid leave day, never the two-day absence penalty', async () => {
    const emp = await employee();
    await saveRemainingLeaveBalances(admin, 2026, [{ employeeId: emp.id, sick: 0 }]);
    const result = await recordAttendanceLeave(admin, emp.id, '2026-11-23', 'SICK');
    expect(result).toMatchObject({ paidDays: 0, unpaidDays: 1, remainingDays: 0 });
    expect((await attendance(emp.id)).attendanceType).toBe('UNPAID_LEAVE');
    const draft = await createPayrollDraft(admin, { employeeId: emp.id, year: 2026, month: 11 });
    expect(Number(draft.unpaidDays)).toBe(1);
    expect(Number(draft.allowancesEarned)).toBe(29);
  });

  it('splits a fractional remaining day without overdrawing the balance', async () => {
    const emp = await employee();
    await saveRemainingLeaveBalances(admin, 2026, [{ employeeId: emp.id, sick: 0.5 }]);
    expect(await recordAttendanceLeave(admin, emp.id, '2026-11-23', 'SICK')).toMatchObject({ paidDays: 0.5, unpaidDays: 0.5, remainingDays: 0 });
    const draft = await createPayrollDraft(admin, { employeeId: emp.id, year: 2026, month: 11 });
    expect(Number(draft.unpaidDays)).toBe(0.5);
    expect(Number(draft.allowancesEarned)).toBe(29.5);
  });

  it('pays daily workers for the covered fraction instead of treating paid leave as an unpaid absence', async () => {
    const emp = await employee('DAILY_WORKER');
    await saveRemainingLeaveBalances(admin, 2026, [{ employeeId: emp.id, sick: 0.5 }]);
    await recordAttendanceLeave(admin, emp.id, '2026-11-23', 'SICK');
    const draft = await createPayrollDraft(admin, { employeeId: emp.id, year: 2026, month: 11 });
    expect(draft.workedDays).toBe(0.5);
    expect(Number(draft.basicEarned)).toBe(10);
    expect(Number((await getPayrollById(admin, draft.id)).netPreview)).toBe(10);
  });

  it('does not consume the same day twice when clicked or submitted again', async () => {
    const emp = await employee();
    await saveRemainingLeaveBalances(admin, 2026, [{ employeeId: emp.id, sick: 3 }]);
    const first = await recordAttendanceLeave(admin, emp.id, '2026-11-23', 'SICK');
    const second = await recordAttendanceLeave(admin, emp.id, '2026-11-23', 'SICK');
    expect(second.leaveId).toBe(first.leaveId);
    expect((await balance(emp.id)).remainingDays).toBe('2.00');
  });

  it('serializes concurrent use of the last available sick day', async () => {
    const emp = await employee();
    await saveRemainingLeaveBalances(admin, 2026, [{ employeeId: emp.id, sick: 1 }]);
    const results = await Promise.all(['2026-11-23', '2026-11-24'].map(date => recordAttendanceLeave(admin, emp.id, date, 'SICK')));
    expect(results.reduce((sum, row) => sum + row.paidDays, 0)).toBe(1);
    expect(results.reduce((sum, row) => sum + row.unpaidDays, 0)).toBe(1);
    expect((await balance(emp.id)).remainingDays).toBe('0.00');
  });

  it('cancels leave once, restores the paid balance and unlocks ordinary attendance entry', async () => {
    const emp = await employee();
    await saveRemainingLeaveBalances(admin, 2026, [{ employeeId: emp.id, sick: 2 }]);
    const result = await recordAttendanceLeave(admin, emp.id, '2026-11-23', 'SICK');
    await expect(markPresent(admin, emp.id, '2026-11-23')).rejects.toThrow('إجازة معتمدة');
    await expect(markAbsent(admin, emp.id, '2026-11-23')).rejects.toThrow('إجازة معتمدة');
    await cancelLeaveRequest(admin, result.leaveId);
    await cancelLeaveRequest(admin, result.leaveId);
    expect((await balance(emp.id)).remainingDays).toBe('2.00');
    expect(await attendance(emp.id)).toBeUndefined();
    await markPresent(admin, emp.id, '2026-11-23');
    expect((await attendance(emp.id)).attendanceType).toBe('PRESENT');
  });

  it('switches a directly recorded annual day to sick and restores the annual balance', async () => {
    const emp = await employee();
    await saveRemainingLeaveBalances(admin, 2026, [{ employeeId: emp.id, annual: 3, sick: 2 }]);
    await recordAttendanceLeave(admin, emp.id, '2026-11-23', 'ANNUAL');
    await recordAttendanceLeave(admin, emp.id, '2026-11-23', 'SICK');
    expect((await balance(emp.id, 'ANNUAL')).remainingDays).toBe('3.00');
    expect((await balance(emp.id)).remainingDays).toBe('1.00');
  });

  it('keeps annual insufficiency explicit without silently charging salary', async () => {
    const emp = await employee();
    await saveRemainingLeaveBalances(admin, 2026, [{ employeeId: emp.id, annual: 0 }]);
    await expect(recordAttendanceLeave(admin, emp.id, '2026-11-23', 'ANNUAL')).rejects.toThrow('غير كافٍ');
    expect(await attendance(emp.id)).toBeUndefined();
  });

  it('links approved requests over multiple dates, splitting sick coverage only once', async () => {
    const emp = await employee();
    await saveRemainingLeaveBalances(admin, 2026, [{ employeeId: emp.id, sick: 0.5 }]);
    const req = await createLeaveRequest(admin, { employeeId: emp.id, leaveType: 'SICK', paid: true,
      startDate: '2026-11-23', endDate: '2026-11-24', chargeDays: 2 });
    await approveLeaveRequest(hr, req.id);
    expect(Number((await attendance(emp.id)).paidLeaveDays)).toBe(0.5);
    expect(Number((await attendance(emp.id)).unpaidDays)).toBe(0.5);
    expect(Number((await attendance(emp.id, '2026-11-24')).unpaidDays)).toBe(1);
    expect((await balance(emp.id)).usedDays).toBe('0.50');
    const [history] = await getLeaveRequests(admin, { employeeId: emp.id });
    expect(history.paidDays).toBe('0.50'); expect(history.unpaidDays).toBe('1.50');
  });

  it('does not replace leave when bulk present overwrites ordinary records', async () => {
    const emp = await employee();
    await saveRemainingLeaveBalances(admin, 2026, [{ employeeId: emp.id, sick: 0 }]);
    await recordAttendanceLeave(admin, emp.id, '2026-11-25', 'SICK');
    await bulkMarkPresentForDate(admin, '2026-11-25', false);
    expect((await attendance(emp.id, '2026-11-25')).attendanceType).toBe('UNPAID_LEAVE');
  });

  it('shows category and remaining balance in the attendance sheet', async () => {
    const emp = await employee();
    await saveRemainingLeaveBalances(admin, 2026, [{ employeeId: emp.id, sick: 4 }]);
    await recordAttendanceLeave(admin, emp.id, '2026-11-23', 'SICK');
    const row = (await getDailyAttendanceSheet(admin, '2026-11-23')).find((r: any) => r.employee.id === emp.id)!;
    expect(row.leaveType).toBe('SICK'); expect(row.sickRemaining).toBe(3);
  });

  it('rejects another employee balance and rejects invalid dates or year boundaries', async () => {
    const a = await employee(), b = await employee();
    await saveRemainingLeaveBalances(admin, 2026, [{ employeeId: a.id, annual: 5 }]);
    const annual = await balance(a.id, 'ANNUAL');
    await expect(createLeaveRequest(admin, { employeeId: b.id, balanceId: annual.id, paid: true,
      startDate: '2026-11-23', endDate: '2026-11-23', chargeDays: 1 })).rejects.toThrow('لا يخص');
    await expect(recordAttendanceLeave(admin, a.id, '2026-02-30', 'SICK')).rejects.toThrow('غير صالح');
    await expect(createLeaveRequest(admin, { employeeId: a.id, paid: false,
      startDate: '2026-12-31', endDate: '2027-01-01', chargeDays: 2 })).rejects.toThrow('السنة نفسها');
  });

  it('blocks balance changes and paid leave entry for unauthorized roles', async () => {
    const emp = await employee();
    await expect(saveRemainingLeaveBalances(supervisor, 2026, [{ employeeId: emp.id, sick: 5 }])).rejects.toThrow();
    await expect(recordAttendanceLeave(supervisor, emp.id, '2026-11-23', 'SICK')).rejects.toThrow();
  });

  it('rejects the complete import batch if any row is invalid', async () => {
    const emp = await employee();
    await expect(saveRemainingLeaveBalances(admin, 2026, [{ employeeId: emp.id, annual: 5 }, { employeeId: '00000000-0000-0000-0000-000000000001', sick: 2 }])).rejects.toThrow();
    expect((await balance(emp.id, 'ANNUAL')).remainingDays).toBe('0.00');
    await expect(saveRemainingLeaveBalances(admin, 2026, [{ employeeId: emp.id, sick: -1 }])).rejects.toThrow();
  });

  it('protects closed payroll periods from changing or canceling leave', async () => {
    const emp = await employee();
    await saveRemainingLeaveBalances(admin, 2026, [{ employeeId: emp.id, sick: 0 }]);
    const leave = await recordAttendanceLeave(admin, emp.id, '2026-11-23', 'SICK');
    await getDb().insert(schema.payroll).values({ employeeId: emp.id, periodStart: '2026-11-01', periodEnd: '2026-11-30', status: 'APPROVED', netPay: '100.000' });
    await expect(cancelLeaveRequest(admin, leave.leaveId)).rejects.toThrow('معتمد أو مدفوع');
    await expect(recordAttendanceLeave(admin, emp.id, '2026-11-24', 'SICK')).rejects.toThrow('معتمد أو مدفوع');
    expect((await attendance(emp.id)).leaveId).toBe(leave.leaveId);
  });

  it('accepts Arabic numerals while rejecting blank or malformed balance values', () => {
    expect(parseLeaveNumber('١٢٫٥')).toBe(12.5); expect(parseLeaveNumber('٣')).toBe(3);
    expect(Number.isNaN(parseLeaveNumber(''))).toBe(true); expect(Number.isNaN(parseLeaveNumber('2days'))).toBe(true);
  });

  it('loads just the affected employee and returns a compact view without private profile fields', async () => {
    const a = await employee(), b = await employee();
    await markPresent(admin, a.id, '2026-11-23');
    const rows = await getDailyAttendanceSheet(admin, '2026-11-23', undefined, a.id);
    expect(rows).toHaveLength(1); expect(rows[0].employee.id).toBe(a.id);
    expect(rows[0].employee).not.toHaveProperty('dailyRate');
    expect(rows[0].employee).not.toHaveProperty('identityImageFront');
    expect(rows.some((r: any) => r.employee.id === b.id)).toBe(false);
    const view = attendanceRowView(rows[0]);
    expect(typeof view.attendance?.clockIn).toBe('string');
    expect(view.attendance).not.toHaveProperty('createdBy');
    expect(view.attendance).not.toHaveProperty('updatedAt');
  });

  it('preserves payroll locking and historical employee coverage in the joined attendance query', async () => {
    const emp = await employee();
    await markPresent(admin, emp.id, '2026-10-26');
    await getDb().insert(schema.payroll).values({ employeeId: emp.id, periodStart: '2026-10-01', periodEnd: '2026-10-31', status: 'APPROVED', netPay: '100.000' });
    await getDb().update(schema.employees).set({ status: 'TERMINATED', endDate: '2026-10-30' }).where(eq(schema.employees.id, emp.id));
    const [row] = await getDailyAttendanceSheet(admin, '2026-10-26', undefined, emp.id);
    expect(row.employee.id).toBe(emp.id); expect(row.isLocked).toBe(true);
    expect(await getDailyAttendanceSheet(admin, '2026-11-23', undefined, emp.id)).toHaveLength(0);
  });
});
