import { beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { getDb, getPglite, schema } from '../src/db';
import { runMigrations } from '../src/db/migrate';
import { attendanceEarningsBasis } from '../src/lib/utils/payroll-earnings';
import { computeNetPayroll } from '../src/lib/utils/payroll-calculation';
import { socialSecurityApplies } from '../src/lib/utils/social-security';
import { createPayrollDraft, updatePayrollDraft, refreshPayrollDraft, approvePayroll, getPayrollById,
  getPayrolls, getMonthlyPayrollAdjustmentSheet } from '../src/lib/services/payroll-service';
import { getPayslipData, getBatchPayslipData } from '../src/lib/services/payslip-service';
import { getPayrollRegisterReport } from '../src/lib/services/report-service';
import type { UserSession } from '../src/lib/auth/rbac';

const dates = Array.from({ length: 30 }, (_, i) => `2026-11-${String(i + 1).padStart(2, '0')}`)
  .filter(date => new Date(date + 'T12:00:00Z').getUTCDay() !== 5);
const basis = (salary: number, count: number) => attendanceEarningsBasis(salary, '2026-01-01', null, '2026-11-01', '2026-11-30',
  dates.slice(0, count).map(workDate => ({ workDate, attendanceType: 'PRESENT' })));

describe('Social security uses contractual basic regardless of attendance', () => {
  it.each([[550, 8, 41.25], [500, 8, 37.5], [290, 8, 21.75], [290, 14, 21.75], [550, 0, 41.25]])(
    'basic %s, actual days %s: fixed contribution %s', (salary, days, expected) => {
      const earningsBasis = basis(salary, days);
      const result = computeNetPayroll({ basicEarned: salary, earningsBasis, allowancesEarned: 0, socialSecurityRegistered: true });
      expect(result.basicEarned).toBe(salary);
      expect(result.socialSecurityDeduction).toBe(expected);
      expect(result.netPreview).toBe(Math.round((result.attendanceEarnings - expected) * 1000) / 1000);
    });
  it('charges no contribution before registration or for an unregistered employee', () => {
    const employee = { socialSecurityRegistered: true, socialSecurityRegistrationDate: '2026-11-01' };
    expect(socialSecurityApplies(employee, '2026-10-31')).toBe(false);
    expect(socialSecurityApplies(employee, '2026-11-30')).toBe(true);
    expect(computeNetPayroll({ basicEarned: 550, earningsBasis: basis(550, 8), allowancesEarned: 0,
      socialSecurityRegistered: socialSecurityApplies(employee, '2026-10-31') }).socialSecurityDeduction).toBe(0);
    expect(computeNetPayroll({ basicEarned: 550, earningsBasis: basis(550, 8), socialSecurityRegistered: false }).socialSecurityDeduction).toBe(0);
  });
  it('shows an insufficient earned amount as a negative draft instead of reducing the contribution', () => {
    const result = computeNetPayroll({ basicEarned: 290, earningsBasis: basis(290, 1), allowancesEarned: 0, socialSecurityRegistered: true });
    expect(result.attendanceEarnings).toBe(9.667);
    expect(result.socialSecurityDeduction).toBe(21.75);
    expect(result.netPreview).toBe(-12.083);
  });
});

const admin: UserSession = { id: '83111111-1111-1111-1111-111111111111', email: 'fixed-ss@test.invalid', fullName: 'Synthetic administrator', role: 'ADMIN', active: true };
const db = getDb();
async function employee(salary: number, actualDays = 8) {
  const [emp] = await db.insert(schema.employees).values({ employeeNo: `SS-${salary}-${actualDays}`, name: 'Synthetic social security worker',
    department: 'Tests', jobTitle: 'Test', startDate: '2026-01-01', socialSecurityRegistered: true, socialSecurityRegistrationDate: '2026-11-01' }).returning();
  await db.insert(schema.contracts).values({ employeeId: emp.id, startDate: '2026-01-01', monthlyBasic: salary.toFixed(3), monthlyAllowances: '30.000',
    unpaidDayRate: (salary / 30).toFixed(3), otRate: (salary / 120).toFixed(3), contractSigned: true, contractSignedDate: '2026-01-01' });
  await db.insert(schema.attendance).values(dates.map((workDate, index) => ({ employeeId: emp.id, workDate,
    attendanceType: index < actualDays ? 'PRESENT' as const : 'ABSENT' as const, unpaidDays: index < actualDays ? '0' : '1', status: 'APPROVED' as const })));
  await db.insert(schema.attendance).values({ employeeId: emp.id, workDate: '2026-10-01', attendanceType: 'PRESENT' });
  return emp;
}
beforeAll(async () => {
  await runMigrations(getPglite());
  await db.insert(schema.users).values(admin);
  await db.insert(schema.settings).values({ companyName: 'Isolated social security tests', payrollPolicyConfirmed: true });
});
describe('The fixed contribution is consistent through the payroll lifecycle', () => {
  it.each([[550, 41.25], [290, 21.75]])('keeps %s basic and %s contribution across all financial views', async (salary, expected) => {
    const emp = await employee(salary);
    const prior = await createPayrollDraft(admin, { employeeId: emp.id, year: 2026, month: 10, allowancesEarned: 0 });
    expect((await getPayrollById(admin, prior.id)).socialSecurityDeduction).toBe('0.000');
    const draft = await createPayrollDraft(admin, { employeeId: emp.id, year: 2026, month: 11, allowancesEarned: 0 });
    await updatePayrollDraft(admin, { payrollId: draft.id, otherAdditions: 5 });
    await refreshPayrollDraft(admin, draft.id);
    const detail = await getPayrollById(admin, draft.id);
    const list = (await getPayrolls(admin, { month: '2026-11', employeeId: emp.id }))[0];
    const slip = await getPayslipData(admin, draft.id);
    const batch = (await getBatchPayslipData(admin, { month: '2026-11', employeeId: emp.id }))[0];
    const report = (await getPayrollRegisterReport(admin, '2026-11')).find(row => row.employeeNo === emp.employeeNo)!;
    const sheet = (await getMonthlyPayrollAdjustmentSheet(admin, '2026-11')).rows.find(row => row.employeeId === emp.id)!;
    expect([detail, list, slip, batch, report].map(row => Number(row.socialSecurityDeduction))).toEqual(Array(5).fill(expected));
    expect(sheet.socialSecurityDeduction).toBe(expected);
    expect(Number(detail.basicEarned)).toBe(salary);
    expect(Number(detail.attendanceEarnings)).toBe(Math.round(salary * 1000 * 8 / 30) / 1000);
    expect([list.netPreview, slip.netPay, batch.netPay, report.netCalculated].map(Number)).toEqual(Array(4).fill(Number(detail.netPreview)));
    expect(sheet.netPreview).toBe(Number(detail.netPreview));
    const approved = await approvePayroll(admin, draft.id);
    expect(approved.calculationSnapshot.calculation.socialSecurityDeduction).toBe(expected);
    await db.update(schema.employees).set({ socialSecurityRegistered: false, socialSecurityRegistrationDate: null }).where(eq(schema.employees.id, emp.id));
    expect(Number((await getPayslipData(admin, draft.id)).socialSecurityDeduction)).toBe(expected);
    expect((await getPayrollById(admin, prior.id)).socialSecurityDeduction).toBe('0.000');
  });
  it('blocks approval of a negative payroll while retaining the full contractual contribution', async () => {
    const emp = await employee(290, 1);
    const draft = await createPayrollDraft(admin, { employeeId: emp.id, year: 2026, month: 11, allowancesEarned: 0 });
    expect(draft.netPreview).toBe('-12.083');
    await expect(approvePayroll(admin, draft.id)).rejects.toThrow('سالب');
    const detail = await getPayrollById(admin, draft.id);
    expect(detail.status).toBe('DRAFT');
    expect(detail.socialSecurityDeduction).toBe('21.750');
  });
});
