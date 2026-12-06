import { beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { attendanceBasic, attendanceEarningsBasis, type PayrollAttendanceRecord } from '../src/lib/utils/payroll-earnings';
import { computeNetPayroll } from '../src/lib/utils/payroll-calculation';
import { getDb, getPglite, schema } from '../src/db';
import { runMigrations } from '../src/db/migrate';
import { createPayrollDraft, refreshPayrollDraft, updatePayrollDraft, approvePayroll, unapprovePayroll, getPayrollById,
  getPayrolls, getMonthlyPayrollAdjustmentSheet, resolvePayrollCalculation } from '../src/lib/services/payroll-service';
import { getPayslipData } from '../src/lib/services/payslip-service';
import type { UserSession } from '../src/lib/auth/rbac';

const workDates = Array.from({ length: 30 }, (_, i) => `2026-11-${String(i + 1).padStart(2, '0')}`)
  .filter(date => new Date(date + 'T12:00:00Z').getUTCDay() !== 5);
const worked = (count: number): PayrollAttendanceRecord[] => workDates.slice(0, count).map(workDate => ({ workDate, attendanceType: 'PRESENT' }));
const basis = (records: PayrollAttendanceRecord[]) => attendanceEarningsBasis(290, '2026-01-01', null, '2026-11-01', '2026-11-30', records);

describe('Actual attendance and the fourteen-day Friday threshold', () => {
  it.each([[0, 0], [1, 9.667], [8, 77.333], [13, 125.667]])('%i actual days earns %s without any Friday pay', (count, amount) => {
    const result = basis(worked(count));
    expect(result.paidFridays).toBe(0);
    expect(result.payableDays).toBe(count);
    expect(attendanceBasic(result)).toBe(amount);
  });
  it('fourteen actual days plus two intervening Fridays earns sixteen days, without subsequent Fridays', () => {
    const result = basis(worked(14));
    expect(result).toMatchObject({ actualWorkDays: 14, paidFridays: 2, payableDays: 16, firstWorkDate: '2026-11-01', lastWorkDate: '2026-11-16' });
    expect(result.includedFridays).toEqual(['2026-11-06', '2026-11-13']);
    expect(attendanceBasic(result)).toBe(154.667);
  });
  it('counts only Fridays inside the actual attendance window', () => {
    const result = basis(worked(14).map(row => ({ ...row, workDate: workDates[workDates.indexOf(row.workDate) + 5] })));
    expect(result.includedFridays).toEqual(['2026-11-13', '2026-11-20']);
    expect(result.includedFridays).not.toContain('2026-11-06');
    expect(result.includedFridays).not.toContain('2026-11-27');
  });
  it('paid annual or sick leave is payable but never qualifies as actual attendance', () => {
    const result = basis([...worked(13), { workDate: workDates[13], attendanceType: 'PAID_LEAVE' }]);
    expect(result).toMatchObject({ actualWorkDays: 13, paidLeaveDays: 1, paidFridays: 0, payableDays: 14 });
    expect(attendanceBasic(result)).toBe(135.333);
  });
  it('keeps an entirely paid-leave month payable with no actual attendance', () => {
    const result = basis(Array.from({ length: 30 }, (_, i) => ({ workDate: `2026-11-${String(i + 1).padStart(2, '0')}`, attendanceType: 'PAID_LEAVE' })));
    expect(result).toMatchObject({ actualWorkDays: 0, paidLeaveDays: 30, paidFridays: 0, payableDays: 30 });
    expect(attendanceBasic(result)).toBe(290);
  });
  it('pays covered sick fractions and excludes exhausted sick leave, absence and holidays', () => {
    const result = basis([...worked(8), { workDate: workDates[8], attendanceType: 'UNPAID_LEAVE', unpaidDays: '0.5' },
      { workDate: workDates[9], attendanceType: 'UNPAID_LEAVE', unpaidDays: '1' },
      { workDate: workDates[10], attendanceType: 'ABSENT', unpaidDays: '2' },
      { workDate: workDates[11], attendanceType: 'HOLIDAY' }]);
    expect(result).toMatchObject({ actualWorkDays: 8, paidLeaveDays: 0.5, payableDays: 8.5 });
    expect(attendanceBasic(result)).toBe(82.167);
  });
  it('never counts the same Friday twice when it is already paid leave', () => {
    const result = basis([...worked(14), { workDate: '2026-11-06', attendanceType: 'PAID_LEAVE' },
      { workDate: '2026-11-13', attendanceType: 'UNPAID_LEAVE', unpaidDays: '0.5' }]);
    expect(result).toMatchObject({ paidLeaveDays: 1.5, paidFridays: 0.5, payableDays: 16 });
  });
  it('bounds actual work to this month and employment dates and deduplicates dates', () => {
    const records = [...worked(14), ...worked(14), { workDate: '2026-10-31', attendanceType: 'PRESENT' },
      { workDate: '2026-12-01', attendanceType: 'PRESENT' }];
    const result = attendanceEarningsBasis(290, '2026-11-02', '2026-11-12', '2026-11-01', '2026-11-30', records);
    expect(result).toMatchObject({ actualWorkDays: 10, paidFridays: 0, payableDays: 10 });
  });
  it('caps monthly basic at thirty days and uses each contract salary', () => {
    expect(attendanceBasic(basis(worked(26)))).toBe(290);
    const result = attendanceEarningsBasis(400, '2026-01-01', null, '2026-11-01', '2026-11-30', worked(8));
    expect(attendanceBasic(result)).toBe(106.667);
  });
  it.each([[550, 146.667], [500, 133.333], [290, 77.333]])('keeps contract basic %s fixed while paying %s for eight days', (monthlyBasic, earned) => {
    const earningsBasis = attendanceEarningsBasis(monthlyBasic, '2026-01-01', null, '2026-11-01', '2026-11-30', worked(8));
    const result = computeNetPayroll({ basicEarned: 999, earningsBasis, allowancesEarned: 0 });
    expect(result.basicEarned).toBe(monthlyBasic);
    expect(result.attendanceEarnings).toBe(earned);
    expect(result.grossPay).toBe(earned);
    expect(result.netPreview).toBe(earned);
  });
  it('presents fixed contract basic for older finalized snapshots without changing frozen financial amounts', () => {
    const earningsBasis = attendanceEarningsBasis(550, '2026-01-01', null, '2026-11-01', '2026-11-30', worked(8));
    const calculation: any = computeNetPayroll({ basicEarned: 146.667, allowancesEarned: 30 });
    delete calculation.attendanceEarnings; // Snapshot format before separating the two amounts
    const record = { status: 'PAID', earningsBasis, netPay: '176.667', calculationSnapshot: { version: 1, calculation } };
    const before = JSON.stringify(record);
    const resolved = resolvePayrollCalculation(record);
    expect(resolved.basicEarned).toBe(550);
    expect(resolved.attendanceEarnings).toBe(146.667);
    expect(resolved.grossPay).toBe(calculation.grossPay);
    expect(resolved.totalDeductions).toBe(calculation.totalDeductions);
    expect(resolved.netPreview).toBe(176.667);
    expect(JSON.stringify(record)).toBe(before);
  });
  it('never charges the excluded absence days again, while preserving overtime and other deductions', () => {
    const earningsBasis = basis(worked(8));
    const calc = computeNetPayroll({ basicEarned: attendanceBasic(earningsBasis), earningsBasis, allowancesEarned: 30,
      unpaidDays: 4, unpaidDayRate: 9.667, otHours: 2, otRate: 0, loanDeduction: 10, lateDeduction: 1,
      otherDeductions: 2, otherAdditions: 5 });
    expect(calc.basicEarned).toBe(290);
    expect(calc.attendanceEarnings).toBe(77.333);
    expect(calc.unpaidDeduction).toBe(0);
    expect(calc.otRate).toBe(2.417);
    expect(calc.netPreview).toBe(104.167);
    expect(computeNetPayroll({ basicEarned: 290, unpaidDays: 2, unpaidDayRate: 9.667, allowancesEarned: 0 }).unpaidDeduction).toBe(19.334);
  });
});

const admin: UserSession = { id: '82111111-1111-1111-1111-111111111111', email: 'attendance-pay@test.invalid', fullName: 'Synthetic admin', role: 'ADMIN', active: true };
const db = getDb();
let employeeId: string;
beforeAll(async () => {
  await runMigrations(getPglite());
  await db.insert(schema.users).values(admin);
  await db.insert(schema.settings).values({ companyName: 'Synthetic attendance pay tests', payrollPolicyConfirmed: true });
  const [employee] = await db.insert(schema.employees).values({ employeeNo: 'ATT-PAY-1', name: 'Synthetic worker', department: 'Tests', jobTitle: 'Test', startDate: '2026-01-01' }).returning();
  employeeId = employee.id;
  await db.insert(schema.contracts).values({ employeeId, startDate: '2026-01-01', monthlyBasic: '290.000', monthlyAllowances: '30.000', unpaidDayRate: '9.667', otRate: '2.417' });
  await db.insert(schema.attendance).values(worked(8).map(row => ({ ...row, employeeId })));
});
describe('Payroll policy across creation, editing, refresh, approval and reports', () => {
  it('derives basic from attendance and preserves manually entered financial adjustments', async () => {
    const created = await createPayrollDraft(admin, { employeeId, year: 2026, month: 11, basicEarned: 999, allowancesEarned: 25 });
    expect(created.basicEarned).toBe('290.000');
    expect(created.attendanceEarnings).toBe('77.333');
    await db.update(schema.payroll).set({ otRate: '3.500', otHours: '2.00' }).where(eq(schema.payroll.id, created.id));
    const updated = await updatePayrollDraft(admin, { payrollId: created.id, basicEarned: 999, otherAdditions: 5, loanDeduction: 10, otherDeductions: 2 });
    expect(updated.basicEarned).toBe('290.000');
    expect(updated.otRate).toBe('3.500');
    expect(updated.allowancesEarned).toBe('25.000');
    const detail = await getPayrollById(admin, created.id);
    expect(detail.netPreview).toBe('102.333');
    expect((await getPayslipData(admin, created.id)).netPay).toBe(detail.netPreview);
    expect((await getPayrolls(admin, { month: '2026-11' }))[0].netPreview).toBe(detail.netPreview);
    const row = (await getMonthlyPayrollAdjustmentSheet(admin, '2026-11')).rows.find(row => row.employeeId === employeeId)!;
    expect(row.basicEarned).toBe(290);
    expect(row.attendanceEarnings).toBe(77.333);
    expect(row.otRate).toBe(3.5);
    expect(row.earningsBasis?.actualWorkDays).toBe(8);
    expect(row.netPreview).toBe(102.333);
  });
  it('refresh crosses the threshold, and approval freezes the calculation until explicitly reopened', async () => {
    const [draft] = await db.select().from(schema.payroll).where(eq(schema.payroll.employeeId, employeeId));
    await db.insert(schema.attendance).values(worked(14).slice(8).map(row => ({ ...row, employeeId })));
    const refreshed = await refreshPayrollDraft(admin, draft.id);
    expect(refreshed.basicEarned).toBe('290.000');
    expect((await getPayrollById(admin, draft.id)).attendanceEarnings).toBe('154.667');
    // Complete attendance is required before approving. Later absences must not create later Friday pay.
    await db.insert(schema.attendance).values(workDates.slice(14).map(workDate => ({ employeeId, workDate, attendanceType: 'ABSENT' as const, unpaidDays: '1' })));
    const approved = await approvePayroll(admin, draft.id);
    expect(approved.basicEarned).toBe('290.000');
    expect(approved.calculationSnapshot.calculation.attendanceEarnings).toBe(154.667);
    expect(approved.earningsBasis.paidFridays).toBe(2);
    const frozen = (await getPayrollById(admin, draft.id)).netPay;
    await db.update(schema.attendance).set({ attendanceType: 'PRESENT', unpaidDays: '0' }).where(eq(schema.attendance.workDate, workDates[14]));
    expect((await getPayrollById(admin, draft.id)).netPay).toBe(frozen);
    await unapprovePayroll(admin, draft.id, 'Synthetic test correction');
    await refreshPayrollDraft(admin, draft.id);
    const reopened = await getPayrollById(admin, draft.id);
    expect(reopened.status).toBe('DRAFT');
    const [stored] = await db.select().from(schema.payroll).where(eq(schema.payroll.id, draft.id));
    expect(stored.calculationSnapshot).toBeNull();
    expect(stored.approvedAt).toBeNull();
    expect(reopened.netPreview).not.toBe(frozen);
    expect(reopened.basicEarned).toBe('290.000');
    expect(reopened.attendanceEarnings).toBe('164.333');
    expect(reopened.earningsBasis.includedFridays).toEqual(['2026-11-06', '2026-11-13']);
  });
});
