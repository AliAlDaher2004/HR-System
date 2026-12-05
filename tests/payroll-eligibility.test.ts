import { beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { getDb, getPglite, schema } from '../src/db';
import { runMigrations } from '../src/db/migrate';
import { getPayrolls, getPayrollById, getMonthlyPayrollAdjustmentSheet, generateBulkPayrollDrafts,
  saveMonthlyPayrollAdjustments, approveBulkPayrollForMonth } from '../src/lib/services/payroll-service';
import { getPayrollRegisterReport } from '../src/lib/services/report-service';
import { getBatchPayslipData } from '../src/lib/services/payslip-service';
import type { UserSession } from '../src/lib/auth/rbac';

const admin: UserSession = { id: '91111111-1111-1111-1111-111111111111', email: 'roster@test.invalid', fullName: 'Roster fixture', role: 'ADMIN', active: true };
const db = getDb();
const employees: Record<string, any> = {};
const visible = ['late', 'novExit', 'paid', 'partial', 'overtime'];
const codes = (keys: string[]) => keys.map(key => 'ROSTER-' + key).sort();

beforeAll(async () => {
  await runMigrations(getPglite());
  await db.insert(schema.users).values(admin);
  await db.insert(schema.settings).values({ companyName: 'Payroll eligibility fixture', payrollPolicyConfirmed: true });
  for (const key of ['endOct', 'novExit', 'noWork', 'absentOnly', 'late', 'paid', 'partial', 'unpaid', 'holiday', 'overtime', 'future', 'decPaid', 'octOnly', 'newWorker']) {
    [employees[key]] = await db.insert(schema.employees).values({ employeeNo: 'ROSTER-' + key, name: key, department: 'Fixture', jobTitle: 'Fixture',
      startDate: key === 'future' ? '2026-12-01' : key === 'newWorker' ? '2026-11-10' : '2026-01-01',
      status: ['endOct', 'novExit'].includes(key) ? 'TERMINATED' : 'ACTIVE',
      endDate: key === 'endOct' ? '2026-10-31' : key === 'novExit' ? '2026-11-15' : null,
    }).returning();
    await db.insert(schema.contracts).values({ employeeId: employees[key].id, startDate: '2026-01-01', monthlyBasic: '300.000', unpaidDayRate: '10.000', otRate: '2.500' });
    if (key !== 'newWorker') await db.insert(schema.payroll).values({ employeeId: employees[key].id, periodStart: '2026-11-01', periodEnd: '2026-11-30', status: 'APPROVED', basicEarned: '300.000', netPay: '300.000' });
  }
  const attendance = async (key: string, date: string, attendanceType: any = 'PRESENT', extra = {}) => {
    await db.insert(schema.attendance).values({ employeeId: employees[key].id, workDate: date, attendanceType, ...extra });
  };
  await attendance('endOct', '2026-10-31');
  await attendance('endOct', '2026-11-01'); // Stray legacy record outside the service period must not restore membership.
  await attendance('novExit', '2026-11-15');
  await attendance('late', '2026-11-01', 'PRESENT', { lateMinutes: 20 });
  for (let day = 1; day <= 30; day++) await attendance('paid', `2026-11-${String(day).padStart(2, '0')}`, 'PAID_LEAVE');
  await attendance('partial', '2026-11-16', 'UNPAID_LEAVE', { unpaidDays: '0.50' });
  await attendance('unpaid', '2026-11-16', 'UNPAID_LEAVE', { unpaidDays: '1.00' });
  await attendance('absentOnly', '2026-11-02', 'UNEXCUSED_ABSENCE', { unpaidDays: '1.00' });
  await attendance('holiday', '2026-11-06', 'HOLIDAY');
  await attendance('overtime', '2026-11-06', 'HOLIDAY', { approvedOtHours: '2.00' });
  await attendance('future', '2026-11-30');
  await attendance('decPaid', '2026-12-01', 'PAID_LEAVE');
  await attendance('octOnly', '2026-10-30');
  await attendance('newWorker', '2026-11-30');
  await db.insert(schema.payroll).values({ employeeId: employees.endOct.id, periodStart: '2026-10-01', periodEnd: '2026-10-31', status: 'PAID', basicEarned: '300.000', netPay: '300.000' });
  for (const key of ['endOct', 'noWork']) await db.insert(schema.loans).values({ employeeId: employees[key].id, date: '2026-10-01', amount: '100.000', status: 'DISBURSED', startMonth: '2026-10' });
});

describe('Monthly payroll membership', () => {
  it('uses the same roster for monthly payrolls, CSV export and batch payslips', async () => {
    const [rows, report, slips] = await Promise.all([getPayrolls(admin, { month: '2026-11' }), getPayrollRegisterReport(admin, '2026-11'), getBatchPayslipData(admin, { month: '2026-11' })]);
    for (const list of [rows, report, slips]) expect(list.map((row: any) => row.employeeNo).sort()).toEqual(codes(visible));
  });
  it('keeps full-month paid leave, partial paid sick leave, late arrivals and actual Friday work eligible', async () => {
    const sheet = await getMonthlyPayrollAdjustmentSheet(admin, '2026-11');
    expect(sheet.rows.map(row => row.employeeNo).sort()).toEqual(codes([...visible, 'newWorker']));
    expect(sheet.summary.totalEmployees).toBe(6);
  });
  it('keeps a former employee in October history while excluding November even with a loan, payroll or stray attendance', async () => {
    expect((await getPayrolls(admin, { month: '2026-10' })).map((row: any) => row.employeeNo)).toContain('ROSTER-endOct');
    expect((await getPayrolls(admin, { employeeId: employees.endOct.id })).map((row: any) => row.periodStart)).toEqual(['2026-10-01']);
    const [saved] = await db.select().from(schema.payroll).where(and(eq(schema.payroll.employeeId, employees.endOct.id), eq(schema.payroll.periodStart, '2026-11-01')));
    expect(saved.netPay).toBe('300.000');
    expect((await getPayrollById(admin, saved.id)).netPay).toBe('300.000');
  });
  it('bulk generation creates drafts only for eligible workers and never recreates absent former workers', async () => {
    const result = await generateBulkPayrollDrafts(admin, { year: 2026, month: 11 });
    expect(result.totalActiveCount).toBe(6);
    expect(result.successCount).toBe(1);
    expect(result.skippedCount).toBe(5);
    expect(result.errors).toEqual([]);
  });
  it('stale adjustment submissions and bulk approval cannot pay an employee with no work or paid leave', async () => {
    const [worker] = await db.insert(schema.employees).values({ employeeNo: 'ROSTER-absent-2027', name: 'Absent fixture', department: 'Fixture', jobTitle: 'Fixture', startDate: '2026-01-01' }).returning();
    const [draft] = await db.insert(schema.payroll).values({ employeeId: worker.id, periodStart: '2027-01-01', periodEnd: '2027-01-31', basicEarned: '300.000' }).returning();
    for (let day = 1; day <= 31; day++) await db.insert(schema.attendance).values({ employeeId: worker.id, workDate: `2027-01-${String(day).padStart(2, '0')}`, attendanceType: 'ABSENT', unpaidDays: '1.00' });
    expect(await approveBulkPayrollForMonth(admin, '2027-01')).toEqual({ approvedCount: 0, errors: [] });
    expect((await saveMonthlyPayrollAdjustments(admin, '2027-01', [{ employeeId: worker.id, basicEarned: 999 }])).savedCount).toBe(0);
    const [stored] = await db.select().from(schema.payroll).where(eq(schema.payroll.id, draft.id));
    expect(stored).toMatchObject({ status: 'DRAFT', basicEarned: '300.000' });
  });
});
