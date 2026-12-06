import { beforeAll, describe, expect, it } from 'vitest';
import { getDb, getPglite, schema } from '../src/db';
import { runMigrations } from '../src/db/migrate';
import { attendanceEarningsBasis } from '../src/lib/utils/payroll-earnings';
import { computeNetPayroll } from '../src/lib/utils/payroll-calculation';
import { payslipPresentation } from '../src/lib/utils/payslip-presentation';
import { getPayslipData, getBatchPayslipData } from '../src/lib/services/payslip-service';
import type { UserSession } from '../src/lib/auth/rbac';

const dates = Array.from({ length: 30 }, (_, i) => `2026-11-${String(i + 1).padStart(2, '0')}`)
  .filter(date => new Date(date + 'T12:00:00Z').getUTCDay() !== 5);
const worked = (count: number) => dates.slice(0, count).map(workDate => ({ workDate, attendanceType: 'PRESENT' }));
const basis = (basic: number, count: number) => attendanceEarningsBasis(basic, '2026-01-01', null, '2026-11-01', '2026-11-30', worked(count));

describe('Employee receipt absence presentation', () => {
  it('shows the screenshot example as full basic plus one explicit absence deduction while preserving net', () => {
    const earningsBasis = basis(550, 25);
    const calc = computeNetPayroll({ earningsBasis, basicEarned: 550, allowancesEarned: 29, deliveryAllowance: 10,
      gratuities: 100, otHours: 25, otRate: 4.583, socialSecurityRegistered: true, loanDeduction: 200 });
    const before = JSON.stringify(calc);
    const shown = payslipPresentation(calc, earningsBasis);
    expect(calc.attendanceEarnings).toBe(531.667);
    expect(shown).toEqual({ grossPay: 803.575, totalDeductions: 259.583, unpaidDeduction: 18.333, unpaidDays: 1, unpaidDayRate: 550 / 30 });
    expect(Math.round((shown.grossPay - shown.totalDeductions) * 1000) / 1000).toBe(543.992);
    expect(calc.netPreview).toBe(543.992);
    expect(JSON.stringify(calc)).toBe(before);
  });
  it.each([[8, 22, 212.667], [14, 14, 135.333], [26, 0, 0]])('accounts for %s actual days as %s deduction days and %s JOD', (actual, days, amount) => {
    const earningsBasis = basis(290, actual);
    const calc = computeNetPayroll({ earningsBasis, basicEarned: 290, allowancesEarned: 0, socialSecurityRegistered: true });
    const shown = payslipPresentation(calc, earningsBasis);
    expect(shown.grossPay).toBe(290);
    expect(shown.unpaidDays).toBe(days);
    expect(shown.unpaidDeduction).toBe(amount);
    expect(Math.round((shown.grossPay - shown.totalDeductions) * 1000) / 1000).toBe(calc.netPreview);
    expect(calc.socialSecurityDeduction).toBe(21.75);
  });
  it('protects paid leave and covered sick fractions from a second deduction', () => {
    const earningsBasis = attendanceEarningsBasis(290, '2026-01-01', null, '2026-11-01', '2026-11-30', [
      ...worked(8), { workDate: dates[8], attendanceType: 'UNPAID_LEAVE', unpaidDays: '0.5' }]);
    const calc = computeNetPayroll({ earningsBasis, basicEarned: 290, allowancesEarned: 0, socialSecurityRegistered: true });
    const shown = payslipPresentation(calc, earningsBasis);
    expect(shown.unpaidDays).toBe(21.5);
    expect(shown.unpaidDeduction).toBe(207.833);
    expect(Math.round((shown.grossPay - shown.totalDeductions) * 1000) / 1000).toBe(calc.netPreview);
    const allPaid = attendanceEarningsBasis(290, '2026-01-01', null, '2026-11-01', '2026-11-30',
      Array.from({ length: 30 }, (_, i) => ({ workDate: `2026-11-${String(i + 1).padStart(2, '0')}`, attendanceType: 'PAID_LEAVE' })));
    expect(payslipPresentation(computeNetPayroll({ basicEarned: 290, earningsBasis: allPaid }), allPaid).unpaidDeduction).toBe(0);
  });
  it('settles a one-fils rounding difference against the saved earned amount without changing net', () => {
    const earningsBasis = attendanceEarningsBasis(290.01, '2026-01-01', null, '2026-11-01', '2026-11-30',
      [{ workDate: '2026-11-01', attendanceType: 'UNPAID_LEAVE', unpaidDays: '0.5' }]);
    const calc = computeNetPayroll({ basicEarned: 290.01, earningsBasis, allowancesEarned: 0 });
    const shown = payslipPresentation(calc, earningsBasis);
    expect(calc.attendanceEarnings).toBe(4.834);
    expect(shown.unpaidDays).toBe(29.5);
    expect(shown.unpaidDeduction).toBe(285.176);
    expect(Math.round((shown.grossPay - shown.totalDeductions) * 1000) / 1000).toBe(calc.netPreview);
  });
  it('retains existing legacy deductions and daily-worker calculations', () => {
    const legacy = computeNetPayroll({ basicEarned: 600, allowancesEarned: 30, unpaidDays: 2, unpaidDayRate: 20 });
    expect(payslipPresentation(legacy)).toEqual({ grossPay: 630, totalDeductions: 40, unpaidDeduction: 40, unpaidDays: 2, unpaidDayRate: 20 });
    const daily = computeNetPayroll({ employmentType: 'DAILY_WORKER', basicEarned: 80, workedDays: 8, dailyRate: 10 });
    expect(payslipPresentation(daily).grossPay).toBe(daily.grossPay);
    expect(payslipPresentation(daily).unpaidDeduction).toBe(0);
  });
});

const admin: UserSession = { id: '86111111-1111-1111-1111-111111111111', email: 'receipt-view@test.invalid', fullName: 'Synthetic administrator', role: 'ADMIN', active: true };
const db = getDb();
const records: Record<string, any> = {};
beforeAll(async () => {
  await runMigrations(getPglite());
  await db.insert(schema.users).values(admin);
  await db.insert(schema.settings).values({ companyName: 'Synthetic receipt tests' });
  for (const status of ['DRAFT', 'APPROVED', 'PAID'] as const) {
    const [emp] = await db.insert(schema.employees).values({ employeeNo: 'RECEIPT-' + status, name: 'Synthetic receipt worker',
      department: 'Tests', jobTitle: 'Test', startDate: '2026-01-01', socialSecurityRegistered: true, socialSecurityRegistrationDate: '2026-11-01' }).returning();
    const [contract] = await db.insert(schema.contracts).values({ employeeId: emp.id, startDate: '2026-01-01', monthlyBasic: '550.000',
      monthlyAllowances: '29.000', unpaidDayRate: '18.333', otRate: '4.583' }).returning();
    await db.insert(schema.attendance).values(worked(25).map(row => ({ ...row, attendanceType: 'PRESENT' as const, employeeId: emp.id })));
    const earningsBasis = basis(550, 25);
    const calculation = computeNetPayroll({ earningsBasis, basicEarned: 550, allowancesEarned: 29, deliveryAllowance: 10, gratuities: 100,
      otHours: 25, otRate: 4.583, socialSecurityRegistered: true, loanDeduction: 200 });
    [records[status]] = await db.insert(schema.payroll).values({ employeeId: emp.id, contractId: contract.id, periodStart: '2026-11-01', periodEnd: '2026-11-30',
      status, earningsBasis, basicEarned: '550.000', allowancesEarned: '29.000', deliveryAllowance: '10.000', gratuities: '100.000',
      otHours: '25.00', otRate: '4.583', loanDeduction: '200.000', unpaidDays: '1.00', unpaidDayRate: '18.333',
      netPay: status === 'DRAFT' ? null : calculation.netPreview.toFixed(3), calculationSnapshot: status === 'DRAFT' ? null : { version: 1, calculation } }).returning();
  }
});
describe('Individual and batch receipts share the presentation without rewriting payroll', () => {
  it.each(['DRAFT', 'APPROVED', 'PAID'])('%s: balances full basic and absence deduction with the authoritative net', async status => {
    const before = await db.select().from(schema.payroll);
    const single = await getPayslipData(admin, records[status].id);
    const batch = (await getBatchPayslipData(admin, { month: '2026-11', status: status as 'DRAFT' | 'APPROVED' | 'PAID' })).find(row => row.employeeNo === 'RECEIPT-' + status)!;
    expect(batch).toEqual(single);
    expect(single).toMatchObject({ basicEarned: '550.000', unpaidDays: '1.00', unpaidDayRate: '18.333333', unpaidDeduction: '18.333',
      totalEarnings: '803.575', totalDeductions: '259.583', netPay: '543.992', socialSecurityDeduction: '41.250' });
    expect(await db.select().from(schema.payroll)).toEqual(before);
  });
});
