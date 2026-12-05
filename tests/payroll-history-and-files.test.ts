import { beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { NextRequest } from 'next/server';
import { getDb, getPglite, schema } from '../src/db';
import { runMigrations } from '../src/db/migrate';
import { createPayrollDraft, refreshPayrollDraft, updatePayrollDraft, approvePayroll, getPayrollById, getPayrolls,
  deletePayrollRun, getMonthlyPayrollAdjustmentSheet } from '../src/lib/services/payroll-service';
import { getPayslipData, getBatchPayslipData } from '../src/lib/services/payslip-service';
import { getPayrollRegisterReport } from '../src/lib/services/report-service';
import { uploadPrivateFile, readPrivateFile, getSignedDownloadUrl, PRIVATE_BUCKETS } from '../src/lib/supabase/storage';
import { GET as download } from '../src/app/api/storage/download/route';
import type { UserSession } from '../src/lib/auth/rbac';

const admin: UserSession = { id: '81111111-1111-1111-1111-111111111111', email: 'history@test.invalid', fullName: 'History test', role: 'ADMIN', active: true };
const accountant: UserSession = { ...admin, role: 'ACCOUNTANT' };
let employee: any;
const db = getDb();

beforeAll(async () => {
  await runMigrations(getPglite());
  await db.insert(schema.users).values(admin);
  await db.insert(schema.settings).values({ companyName: 'Isolated financial tests', payrollPolicyConfirmed: true });
  [employee] = await db.insert(schema.employees).values({ employeeNo: 'HISTORY-1', name: 'Synthetic employee', department: 'Tests', jobTitle: 'Test',
    startDate: '2026-01-01', socialSecurityRegistered: true, socialSecurityRegistrationDate: '2026-11-01' }).returning();
  await db.insert(schema.contracts).values({ employeeId: employee.id, startDate: '2026-01-01', monthlyBasic: '600.000', monthlyAllowances: '0.000', unpaidDayRate: '20.000', otRate: '5.000', contractSigned: true, contractSignedDate: '2026-01-01' });
  await db.insert(schema.attendance).values({ employeeId: employee.id, workDate: '2026-10-01', attendanceType: 'PRESENT' });
  for (const month of ['09', '11']) for (let day = 1; day <= 30; day++) {
    const date = `2026-${month}-${String(day).padStart(2, '0')}`;
    if (new Date(date + 'T12:00:00Z').getUTCDay() === 5) continue;
    await db.insert(schema.attendance).values({ employeeId: employee.id, workDate: date, attendanceType: 'PRESENT', status: 'APPROVED',
      clockIn: new Date(date + 'T08:00:00Z'), clockOut: new Date(date + 'T17:00:00Z'), workedMinutes: 480 });
  }
});

describe('Historical payroll stability', () => {
  it('November registration never deducts social security from October across screens, reports and printed payslips', async () => {
    const [record] = await db.insert(schema.payroll).values({ employeeId: employee.id, periodStart: '2026-10-01', periodEnd: '2026-10-31',
      basicEarned: '600.000', netPay: '600.000', status: 'PAID' }).returning();
    const detail = await getPayrollById(admin, record.id);
    const list = await getPayrolls(admin, { month: '2026-10' });
    const report = await getPayrollRegisterReport(admin, '2026-10');
    const slip = await getPayslipData(admin, record.id);
    const [batch] = await getBatchPayslipData(admin, { month: '2026-10' });
    const sheet = await getMonthlyPayrollAdjustmentSheet(admin, '2026-10');
    expect([detail.netPay, list[0].netPay, report[0].netCalculated, slip.netPay, batch.netPay]).toEqual(Array(5).fill('600.000'));
    expect([detail.socialSecurityDeduction, slip.socialSecurityDeduction, batch.socialSecurityDeduction]).toEqual(Array(3).fill('0.000'));
    expect(sheet.rows.find(row => row.employeeId === employee.id)?.netPreview).toBe(600);
    const [stored] = await db.select().from(schema.payroll).where(eq(schema.payroll.id, record.id));
    expect(stored.netPay).toBe('600.000');
    expect(stored.updatedAt).toEqual(record.updatedAt);
    for (const actor of [admin, accountant]) {
      await expect(updatePayrollDraft(actor, { payrollId: record.id, otherAdditions: 25 })).rejects.toThrow();
      await expect(deletePayrollRun(actor, record.id)).rejects.toThrow();
    }
  });

  it('all draft calculation paths apply social security from November and preserve October', async () => {
    const prior = await createPayrollDraft(admin, { employeeId: employee.id, year: 2026, month: 9, allowancesEarned: 0 });
    expect(prior.netPreview).toBe('600.000');
    await refreshPayrollDraft(admin, prior.id);
    await updatePayrollDraft(admin, { payrollId: prior.id, otherAdditions: 5 });
    expect((await getPayrollById(admin, prior.id)).socialSecurityDeduction).toBe('0.000');
    const current = await createPayrollDraft(admin, { employeeId: employee.id, year: 2026, month: 11, allowancesEarned: 0 });
    expect(current.netPreview).toBe('555.000');
    await refreshPayrollDraft(admin, current.id);
    expect((await getPayrollById(admin, current.id)).socialSecurityDeduction).toBe('45.000');
  });

  it('approval freezes the complete calculation even after the employee registration changes', async () => {
    const [draft] = await db.select().from(schema.payroll).where(eq(schema.payroll.periodStart, '2026-11-01'));
    for (let day = 1; day <= 30; day++) {
      const date = `2026-11-${String(day).padStart(2, '0')}`;
      await db.insert(schema.attendance).values({ employeeId: employee.id, workDate: date, attendanceType: 'PRESENT', status: 'APPROVED',
        clockIn: new Date(date + 'T08:00:00Z'), clockOut: new Date(date + 'T17:00:00Z'), workedMinutes: 480 }).onConflictDoNothing();
    }
    const approved = await approvePayroll(admin, draft.id);
    expect(approved.calculationSnapshot).toBeTruthy();
    await db.update(schema.employees).set({ socialSecurityRegistered: false, socialSecurityRegistrationDate: null }).where(eq(schema.employees.id, employee.id));
    const detail = await getPayrollById(admin, approved.id);
    const slip = await getPayslipData(admin, approved.id);
    expect(detail.netPay).toBe(approved.netPay);
    expect(slip.netPay).toBe(approved.netPay);
    expect(detail.socialSecurityDeduction).toBe('45.000');
    expect(slip.socialSecurityDeduction).toBe('45.000');
    await expect(updatePayrollDraft(accountant, { payrollId: approved.id, otherAdditions: 25 })).rejects.toThrow();
    await expect(deletePayrollRun(admin, approved.id)).rejects.toThrow();
    await expect(refreshPayrollDraft(admin, approved.id)).rejects.toThrow();
  });

  it('legacy finalized zero net pay remains zero rather than being recalculated', async () => {
    const [record] = await db.insert(schema.payroll).values({ employeeId: employee.id, periodStart: '2026-08-01', periodEnd: '2026-08-31',
      basicEarned: '600.000', otherDeductions: '600.000', netPay: '0.000', status: 'PAID' }).returning();
    expect((await getPayrollById(admin, record.id)).netPay).toBe('0.000');
    expect((await getPayslipData(admin, record.id)).netPay).toBe('0.000');
  });
});

describe('Database attachment storage', () => {
  const bucket = PRIVATE_BUCKETS.DOCUMENTS;
  it('stores binary content and metadata in PostgreSQL and downloads exactly the same bytes', async () => {
    const content = Buffer.from([0, 255, 1, 2, 13, 10, 128]);
    const result = await uploadPrivateFile(bucket, 'identities/synthetic.png', content, 'image/png');
    expect(result.success).toBe(true);
    const stored = await readPrivateFile(bucket, result.path);
    expect(Buffer.from(stored.content)).toEqual(content);
    expect(stored.sizeBytes).toBe(content.length);
    const { signedUrl } = await getSignedDownloadUrl(bucket, result.path);
    expect(signedUrl).toBeTruthy();
    const response = await download(new NextRequest('http://localhost' + signedUrl));
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('image/png');
    expect(Buffer.from(await response.arrayBuffer())).toEqual(content);
  });
  it('keeps old flattened and bucket-prefixed references usable after migration', async () => {
    await uploadPrivateFile(bucket, 'legacy.pdf', Buffer.from('%PDF legacy test'), 'application/pdf');
    expect((await readPrivateFile(bucket, bucket + '/legacy.pdf')).objectPath).toBe('legacy.pdf');
    expect((await getSignedDownloadUrl(bucket, 'old-folder/legacy.pdf')).signedUrl).toBeTruthy();
  });
  it('upserts only the matching full object path without overwriting a different directory', async () => {
    await uploadPrivateFile(bucket, 'one/file.pdf', Buffer.from('one'), 'application/pdf');
    await uploadPrivateFile(bucket, 'two/file.pdf', Buffer.from('two'), 'application/pdf');
    await uploadPrivateFile(bucket, 'one/file.pdf', Buffer.from('updated'), 'application/pdf');
    expect(Buffer.from((await readPrivateFile(bucket, 'one/file.pdf')).content).toString()).toBe('updated');
    expect(Buffer.from((await readPrivateFile(bucket, 'two/file.pdf')).content).toString()).toBe('two');
  });
  it('rejects unsupported, oversized and invalid-path uploads, and missing downloads', async () => {
    expect((await uploadPrivateFile(bucket, 'bad.html', Buffer.from('x'), 'text/html')).success).toBe(false);
    expect((await uploadPrivateFile(bucket, 'big.pdf', Buffer.alloc(10 * 1024 * 1024 + 1), 'application/pdf')).success).toBe(false);
    expect((await uploadPrivateFile(bucket, '../bad.pdf', Buffer.from('x'), 'application/pdf')).success).toBe(false);
    expect((await getSignedDownloadUrl(bucket, 'missing.pdf')).signedUrl).toBeNull();
  });
  it('rejects expired download links', async () => {
    const { signedUrl } = await getSignedDownloadUrl(bucket, 'legacy.pdf', -1);
    expect((await download(new NextRequest('http://localhost' + signedUrl))).status).toBe(403);
  });
});
