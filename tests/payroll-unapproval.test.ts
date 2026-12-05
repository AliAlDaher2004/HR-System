import { beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { getDb, getPglite, schema } from '../src/db';
import { runMigrations } from '../src/db/migrate';
import { unapprovePayroll, approvePayroll, confirmPayrollPayment, updatePayrollDraft, computeNetPayroll } from '../src/lib/services/payroll-service';
import { isAttendanceLocked } from '../src/lib/services/attendance-service';
import type { UserSession } from '../src/lib/auth/rbac';

const admin: UserSession = { id: 'a1111111-1111-1111-1111-111111111111', email: 'unapprove@test.invalid', fullName: 'Unapproval fixture', role: 'ADMIN', active: true };
const db = getDb();
let sequence = 0;

beforeAll(async () => {
  await runMigrations(getPglite());
  await db.insert(schema.users).values(admin);
  await db.insert(schema.settings).values({ companyName: 'Isolated unapproval fixtures', payrollPolicyConfirmed: true });
});

async function fixture(status: 'DRAFT' | 'APPROVED' | 'PAID' | 'CANCELLED' = 'APPROVED', withLoan = false) {
  const [employee] = await db.insert(schema.employees).values({ employeeNo: 'UNAPPROVE-' + ++sequence, name: 'Synthetic employee', department: 'Tests', jobTitle: 'Fixture', startDate: '2026-11-02', endDate: '2026-11-02' }).returning();
  await db.insert(schema.attendance).values({ employeeId: employee.id, workDate: '2026-11-02', attendanceType: 'PRESENT', status: 'APPROVED',
    clockIn: new Date('2026-11-02T08:00:00Z'), clockOut: new Date('2026-11-02T17:00:00Z'), workedMinutes: 480 });
  const calculation = computeNetPayroll({ basicEarned: 300, allowancesEarned: 0, loanDeduction: withLoan ? 30 : 0 });
  const finalized = ['APPROVED', 'PAID'].includes(status);
  const [payroll] = await db.insert(schema.payroll).values({ employeeId: employee.id, periodStart: '2026-11-01', periodEnd: '2026-11-30',
    status, basicEarned: '300.000', loanDeduction: withLoan ? '30.000' : '0.000',
    netPay: finalized ? calculation.netPreview.toFixed(3) : null,
    calculationSnapshot: finalized ? { version: 1, calculation } : null,
    approvedBy: finalized ? admin.id : null, approvedAt: finalized ? new Date('2026-11-30T10:00:00Z') : null,
    paidAt: status === 'PAID' ? new Date('2026-11-30T12:00:00Z') : null,
    paymentMethod: status === 'PAID' ? 'CASH' : null, paymentReference: status === 'PAID' ? 'SYNTHETIC-PAYMENT' : null,
  }).returning();
  let repayment: any = null;
  if (withLoan) {
    const [loan] = await db.insert(schema.loans).values({ employeeId: employee.id, date: '2026-11-01', amount: '100.000', status: 'DISBURSED' }).returning();
    [repayment] = await db.insert(schema.repayments).values({ loanId: loan.id, date: '2026-11-30', amount: '30.000', method: 'PAYROLL', payrollId: payroll.id, status: 'SCHEDULED' }).returning();
  }
  return { employee, payroll, repayment };
}

describe('Reopen an approved, unpaid payroll for correction', () => {
  it('clears only approval state, unlocks attendance and preserves amounts, repayment schedule and the previous approval in the audit', async () => {
    const { employee, payroll, repayment } = await fixture('APPROVED', true);
    expect(await isAttendanceLocked(employee.id, '2026-11-02')).toBe(true);
    const draft = await unapprovePayroll(admin, payroll.id, '  تصحيح خصم التأخير  ');
    expect(draft).toMatchObject({ status: 'DRAFT', netPay: null, calculationSnapshot: null, approvedBy: null, approvedAt: null,
      basicEarned: payroll.basicEarned, loanDeduction: payroll.loanDeduction, updatedBy: admin.id });
    expect(await isAttendanceLocked(employee.id, '2026-11-02')).toBe(false);
    const [savedRepayment] = await db.select().from(schema.repayments).where(eq(schema.repayments.id, repayment.id));
    expect(savedRepayment).toEqual(repayment);
    const [audit] = await db.select().from(schema.auditLog).where(and(eq(schema.auditLog.recordId, payroll.id), eq(schema.auditLog.action, 'UNAPPROVE_PAYROLL')));
    expect(audit).toMatchObject({ oldStatus: 'APPROVED', newStatus: 'DRAFT', actorId: admin.id });
    expect(audit.metadata).toMatchObject({ reason: 'تصحيح خصم التأخير', previousNetPay: '270.000', previousApprovedBy: admin.id,
      previousCalculationSnapshot: payroll.calculationSnapshot });
  });

  it('requires reapproval after correction and freezes a fresh calculation', async () => {
    const { payroll } = await fixture();
    await unapprovePayroll(admin, payroll.id, 'تصحيح الإضافات');
    await expect(confirmPayrollPayment(admin, { payrollId: payroll.id, paymentMethod: 'CASH', paymentReference: 'TEST' })).rejects.toThrow();
    await updatePayrollDraft(admin, { payrollId: payroll.id, allowancesEarned: 0, otherAdditions: 25 });
    const approved = await approvePayroll(admin, payroll.id);
    expect(approved).toMatchObject({ status: 'APPROVED', netPay: '325.000', approvedBy: admin.id });
    expect(approved.calculationSnapshot.calculation.netPreview).toBe(325);
  });

  it.each(['ACCOUNTANT', 'HR', 'SUPERVISOR'] as const)('does not allow %s to undo administrator approval', async role => {
    const { payroll } = await fixture();
    await expect(unapprovePayroll({ ...admin, role }, payroll.id, 'تصحيح اختبار')).rejects.toThrow();
    const [saved] = await db.select().from(schema.payroll).where(eq(schema.payroll.id, payroll.id));
    expect(saved.status).toBe('APPROVED');
  });

  it.each(['DRAFT', 'CANCELLED', 'PAID'] as const)('does not reopen a %s payroll', async status => {
    const { payroll } = await fixture(status);
    await expect(unapprovePayroll(admin, payroll.id, 'تصحيح اختبار')).rejects.toThrow();
    const [saved] = await db.select().from(schema.payroll).where(eq(schema.payroll.id, payroll.id));
    expect(saved).toEqual(payroll);
  });

  it('requires a reason, blocks inactive accounts and rejects duplicate submissions', async () => {
    const { payroll } = await fixture();
    await expect(unapprovePayroll(admin, payroll.id, '  ')).rejects.toThrow();
    await expect(unapprovePayroll(admin, payroll.id, 'x'.repeat(1001))).rejects.toThrow();
    await expect(unapprovePayroll({ ...admin, active: false }, payroll.id, 'تصحيح اختبار')).rejects.toThrow();
    await unapprovePayroll(admin, payroll.id, 'تصحيح اختبار');
    await expect(unapprovePayroll(admin, payroll.id, 'إرسال مكرر')).rejects.toThrow();
    const events = await db.select().from(schema.auditLog).where(and(eq(schema.auditLog.recordId, payroll.id), eq(schema.auditLog.action, 'UNAPPROVE_PAYROLL')));
    expect(events).toHaveLength(1);
  });

  it('does not undo a settled linked loan repayment', async () => {
    const { payroll, repayment } = await fixture('APPROVED', true);
    await db.update(schema.repayments).set({ status: 'PAID' }).where(eq(schema.repayments.id, repayment.id));
    await expect(unapprovePayroll(admin, payroll.id, 'تصحيح اختبار')).rejects.toThrow(/سداد/);
  });

  it('rolls back the status change if audit recording fails', async () => {
    const { payroll } = await fixture();
    await getPglite().exec("CREATE FUNCTION fail_unapproval_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='UNAPPROVE_PAYROLL' THEN RAISE EXCEPTION 'Synthetic audit failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER fail_unapproval_audit BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION fail_unapproval_audit();");
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await expect(unapprovePayroll(admin, payroll.id, 'تصحيح اختبار')).rejects.toThrow(/سجل التدقيق/);
      const [saved] = await db.select().from(schema.payroll).where(eq(schema.payroll.id, payroll.id));
      expect(saved).toEqual(payroll);
    } finally {
      errorLog.mockRestore();
      await getPglite().exec('DROP TRIGGER fail_unapproval_audit ON audit_log; DROP FUNCTION fail_unapproval_audit();');
    }
  });

  it('cannot both revoke approval and confirm payment when requests overlap', async () => {
    const { payroll } = await fixture();
    const results = await Promise.allSettled([unapprovePayroll(admin, payroll.id, 'تصحيح اختبار'),
      confirmPayrollPayment(admin, { payrollId: payroll.id, paymentMethod: 'CASH', paymentReference: 'SYNTHETIC-RACE' })]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    const [saved] = await db.select().from(schema.payroll).where(eq(schema.payroll.id, payroll.id));
    expect(saved.status).toBe(results[0].status === 'fulfilled' ? 'DRAFT' : 'PAID');
    expect(saved.netPay).toBe(saved.status === 'PAID' ? '300.000' : null);
  });
});
