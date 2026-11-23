import { beforeAll, describe, expect, it } from 'vitest';
import { getDb, getPglite, schema } from '../src/db';
import { runMigrations } from '../src/db/migrate';
import { getDashboardSummary } from '../src/lib/services/dashboard-service';
import { UserSession } from '../src/lib/auth/rbac';

const admin: UserSession = { id: 'f1111111-1111-1111-1111-111111111111', email: 'summary@test.invalid', fullName: 'Fixture', role: 'ADMIN', active: true };
describe('Dashboard aggregate data', () => {
  beforeAll(async () => {
    await runMigrations(getPglite());
    const db = getDb();
    const [a, b, c] = await db.insert(schema.employees).values([
      { employeeNo: 'SUMMARY-1', name: 'Fixture A', department: 'Test', jobTitle: 'Fixture', startDate: '2026-01-01', employmentType: 'PERMANENT' },
      { employeeNo: 'SUMMARY-2', name: 'Fixture B', department: 'Test', jobTitle: 'Fixture', startDate: '2026-01-01', employmentType: 'DAILY_WORKER', dailyRate: '20.000' },
      { employeeNo: 'SUMMARY-3', name: 'Fixture C', department: 'Test', jobTitle: 'Fixture', startDate: '2026-01-01', employmentType: 'PROBATIONARY', probationEndDate: '2026-04-01' },
      { employeeNo: 'SUMMARY-4', name: 'Former fixture', department: 'Test', jobTitle: 'Fixture', startDate: '2026-01-01', status: 'TERMINATED', endDate: '2026-10-01' },
    ]).returning();
    await db.insert(schema.attendance).values([
      { employeeId: a.id, workDate: '2026-11-23', attendanceType: 'PRESENT', lateMinutes: 10 },
      { employeeId: b.id, workDate: '2026-11-23', attendanceType: 'PAID_LEAVE' },
    ]);
    await db.insert(schema.contracts).values({ employeeId: a.id, startDate: '2026-01-01', monthlyBasic: '300.000', unpaidDayRate: '10.000', otRate: '2.500' });
    await db.insert(schema.leaveRequests).values({ employeeId: c.id, startDate: '2026-11-24', endDate: '2026-11-24', chargeDays: '1.00', paid: false });
    await db.insert(schema.payroll).values([
      { employeeId: a.id, periodStart: '2026-11-01', periodEnd: '2026-11-30', status: 'APPROVED', netPay: '300.000' },
      { employeeId: b.id, periodStart: '2026-11-01', periodEnd: '2026-11-30', status: 'DRAFT' },
    ]);
  });
  it('returns the correct active roster, day statuses and monthly counts', async () => {
    expect(await getDashboardSummary(admin, '2026-11-23')).toMatchObject({ active: 3, permanent: 1, daily: 1,
      probationary: 1, present: 1, late: 1, leave: 1, marked: 2, absent: 0,
      unsigned: 1, probationDue: 1, pendingLeaves: 1, payrolls: 2, approvedPayrolls: 1 });
  });
  it('does not expose payroll counts to HR or private leave counts to supervisors', async () => {
    expect(await getDashboardSummary({ ...admin, role: 'HR' }, '2026-11-23')).toMatchObject({ payrolls: 0, approvedPayrolls: 0, pendingLeaves: 1 });
    expect(await getDashboardSummary({ ...admin, role: 'SUPERVISOR' }, '2026-11-23')).toMatchObject({ payrolls: 0, approvedPayrolls: 0, pendingLeaves: 0 });
  });
  it('keeps day and payroll period filtering independent of other months', async () => {
    expect(await getDashboardSummary(admin, '2026-10-26')).toMatchObject({ present: 0, leave: 0, marked: 0, payrolls: 0 });
  });
});
