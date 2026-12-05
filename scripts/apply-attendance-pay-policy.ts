/**
 * Explicit maintenance operation. Default: read-only plan and private full backup.
 * npx tsx scripts/apply-attendance-pay-policy.ts --month=2026-11 --backup-root="C:/HR CODEX/backups"
 * npx tsx scripts/apply-attendance-pay-policy.ts --apply="<private plan.json>"
 * Apply reopens only unpaid APPROVED rows and recalculates existing DRAFT rows.
 * Every input is checked again under table locks; changes roll back together.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import dotenv from 'dotenv';
import { Pool, types, type PoolClient } from 'pg';
import { attendanceBasic, attendanceEarningsBasis } from '../src/lib/utils/payroll-earnings';
import { computeNetPayroll } from '../src/lib/utils/payroll-calculation';
import { socialSecurityApplies } from '../src/lib/utils/social-security';

type Row = Record<string, any>;
type Snapshot = Record<string, Row[]>;
const guardTables = ['payroll', 'attendance', 'employees', 'contracts', 'repayments', 'loans', 'settings', 'users'];
const arg = (name: string) => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3);
const canonical = (value: any): any => value && typeof value === 'object'
  ? Array.isArray(value) ? value.map(canonical) : Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(canonical(JSON.parse(JSON.stringify(value))))).digest('hex');
const identifier = (name: string) => 'public."' + name.replace(/"/g, '""') + '"';

async function capture(client: PoolClient): Promise<Snapshot> {
  const { rows: tables } = await client.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename");
  const data: Snapshot = {};
  for (const { tablename } of tables) data[tablename] = (await client.query(`SELECT * FROM ${identifier(tablename)} ORDER BY id`)).rows;
  return data;
}

function makePlan(data: Snapshot, month: string) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('Supply --month=YYYY-MM');
  const lastDay = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate();
  const periodStart = `${month}-01`, periodEnd = `${month}-${lastDay}`;
  const actor = data.users.find(row => row.role === 'ADMIN' && row.active);
  if (!actor) throw new Error('No active administrator exists; no changes allowed.');
  const targets = data.payroll.filter(row => row.period_start === periodStart && ['DRAFT', 'APPROVED'].includes(row.status));
  if (!targets.length) throw new Error('No unpaid payrolls to recalculate.');
  const rows = targets.map(row => {
    if (row.paid_at || row.payment_reference || row.period_end !== periodEnd) throw new Error('Inconsistent payment/period metadata; manual review required.');
    if (data.repayments.some(repayment => repayment.payroll_id === row.id && repayment.status === 'PAID')) {
      throw new Error('Paid loan repayment is linked to an unpaid payroll; no changes allowed.');
    }
    const employee = data.employees.find(emp => emp.id === row.employee_id);
    const contract = data.contracts.find(item => item.id === row.contract_id);
    if (!employee || employee.employment_type === 'DAILY_WORKER' || !contract || contract.employee_id !== employee.id) {
      throw new Error('Missing or incompatible employee/contract; no salary will be guessed.');
    }
    const attendance = data.attendance.filter(item => item.employee_id === employee.id).map(item => ({
      workDate: item.work_date, attendanceType: item.attendance_type, unpaidDays: item.unpaid_days, paidLeaveDays: item.paid_leave_days,
    }));
    const earningsBasis = attendanceEarningsBasis(Number(contract.monthly_basic), employee.start_date, employee.end_date, periodStart, periodEnd, attendance);
    const basicEarned = attendanceBasic(earningsBasis).toFixed(3);
    const n = (key: string) => Number(row[key] ?? 0);
    const calculation = computeNetPayroll({ employmentType: employee.employment_type, earningsBasis, basicEarned: Number(basicEarned),
      workedDays: n('worked_days'), dailyRate: n('daily_rate'), allowancesEarned: n('allowances_earned'),
      deliveryAllowance: n('delivery_allowance'), gratuities: n('gratuities'), otherAdditions: n('other_additions'),
      otHours: n('ot_hours'), otRate: n('ot_rate'), unpaidDays: n('unpaid_days'), unpaidDayRate: n('unpaid_day_rate'),
      lateMinutes: n('late_minutes'), lateDeduction: n('late_deduction'), earlyDepartureMinutes: n('early_departure_minutes'),
      earlyDepartureDeduction: n('early_departure_deduction'), loanDeduction: n('loan_deduction'), otherDeductions: n('other_deductions'),
      socialSecurityRegistered: socialSecurityApplies({ socialSecurityRegistered: employee.social_security_registered,
        socialSecurityRegistrationDate: employee.social_security_registration_date }, periodEnd),
    });
    if (!Number.isFinite(calculation.netPreview)) throw new Error('Invalid numeric calculation; no changes allowed.');
    return { id: row.id, original: row, basicEarned, earningsBasis, calculation };
  });
  return { version: 1, policy: 'ACTUAL_ATTENDANCE_14', month, actor: { id: actor.id, fullName: actor.full_name, role: actor.role },
    sourceHashes: Object.fromEntries(guardTables.map(name => [name, hash(data[name])])), rows,
    summary: { month, payrolls: rows.length, reopened: targets.filter(row => row.status === 'APPROVED').length,
      existingDrafts: targets.filter(row => row.status === 'DRAFT').length,
      belowFourteenDays: rows.filter(row => row.earningsBasis.actualWorkDays < 14).length,
      qualifyingForFridays: rows.filter(row => row.earningsBasis.actualWorkDays >= 14).length,
      noPayableDays: rows.filter(row => row.earningsBasis.payableDays === 0).length,
      negativeNetDrafts: rows.filter(row => row.calculation.netPreview < 0).length,
      changedBasic: rows.filter(row => row.original.basic_earned !== row.basicEarned).length } };
}

async function main() {
  const env = dotenv.parse(await fs.readFile('.env.local'));
  if (!env.DATABASE_URL) throw new Error('DATABASE_URL missing.');
  const pool = new Pool({ connectionString: env.DATABASE_URL, ssl: /supabase|pooler/.test(env.DATABASE_URL) ? { rejectUnauthorized: false } : undefined,
    types: { getTypeParser(oid: number, format: any) { return oid === 1082 ? (value: string) => value : types.getTypeParser(oid, format); } } });
  const client = await pool.connect();
  try {
    const applyFile = arg('apply');
    if (!applyFile) {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const data = await capture(client);
      await client.query('COMMIT');
      const plan = makePlan(data, arg('month') || '');
      const backupRoot = arg('backup-root');
      if (!backupRoot) throw new Error('Supply a private --backup-root outside the repository.');
      const directory = path.resolve(backupRoot, `attendance-policy-${plan.month}-${new Date().toISOString().replace(/[:.]/g, '-')}`);
      const relative = path.relative(process.cwd(), directory);
      if (!relative.startsWith('..') && !path.isAbsolute(relative)) throw new Error('Backup must be outside the repository.');
      await fs.mkdir(directory, { recursive: true });
      await fs.writeFile(path.join(directory, 'database.json'), JSON.stringify(data));
      await fs.writeFile(path.join(directory, 'plan.json'), JSON.stringify(plan, null, 2));
      console.log(JSON.stringify({ mode: 'READ_ONLY_PLAN', ...plan.summary, planPath: path.join(directory, 'plan.json') }));
      return;
    }
    const planPath = path.resolve(applyFile);
    const plan = JSON.parse(await fs.readFile(planPath, 'utf8'));
    if (plan.version !== 1 || plan.policy !== 'ACTUAL_ATTENDANCE_14') throw new Error('Unknown plan format.');
    // Keep an additional full backup immediately before the transaction.
    await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
    await client.query("SET LOCAL lock_timeout = '10s'");
    await client.query(`LOCK TABLE ${[...guardTables, 'audit_log'].map(identifier).join(', ')} IN SHARE ROW EXCLUSIVE MODE`);
    const before = await capture(client);
    const recomputed = makePlan(before, plan.month);
    if (hash(recomputed) !== hash(plan)) throw new Error('Inputs or plan changed since preview. Generate and review a fresh plan.');
    await fs.writeFile(path.join(path.dirname(planPath), 'immediate-before.json'), JSON.stringify(before));
    await client.query(await fs.readFile('src/db/migrations/0004_attendance_earnings_basis.sql', 'utf8'));
    const changes = plan.rows.map((row: Row) => ({ id: row.id, basic_earned: row.basicEarned, earnings_basis: row.earningsBasis }));
    const result = await client.query(`UPDATE public.payroll AS p SET basic_earned = c.basic_earned, earnings_basis = c.earnings_basis,
      status = 'DRAFT', net_pay = NULL, calculation_snapshot = NULL, approved_by = NULL, approved_at = NULL,
      updated_by = $2::uuid, updated_at = NOW()
      FROM jsonb_to_recordset($1::jsonb) AS c(id uuid, basic_earned numeric, earnings_basis jsonb)
      WHERE p.id = c.id AND p.status IN ('DRAFT', 'APPROVED') AND p.paid_at IS NULL RETURNING p.id`,
    [JSON.stringify(changes), plan.actor.id]);
    if (result.rowCount !== plan.rows.length) throw new Error('Target count changed.');
    const reason = 'بتوجيه مدير النظام: فك اعتماد نوفمبر وإعادة احتساب الأساسي حسب الحضور الفعلي؛ استحقاق الجمعات بين أول وآخر حضور عند بلوغ 14 يوم عمل فعلي.';
    const audits = plan.rows.flatMap((row: Row) => [
      ...(row.original.status === 'APPROVED' ? [{ record_id: row.id, action: 'UNAPPROVE_PAYROLL', old_status: 'APPROVED', new_status: 'DRAFT',
        metadata: { reason, executor: 'Codex maintenance', previousNetPay: row.original.net_pay, previousApprovedBy: row.original.approved_by,
          previousApprovedAt: row.original.approved_at, previousCalculationSnapshot: row.original.calculation_snapshot } }] : []),
      { record_id: row.id, action: 'APPLY_ATTENDANCE_PAY_POLICY', old_status: row.original.status, new_status: 'DRAFT',
        metadata: { reason, executor: 'Codex maintenance', policy: plan.policy, month: plan.month,
          previousBasic: row.original.basic_earned, basicEarned: row.basicEarned, earningsBasis: row.earningsBasis } },
    ]);
    await client.query(`INSERT INTO public.audit_log (actor_id, actor_name, actor_role, table_name, record_id, action, old_status, new_status, metadata)
      SELECT $2::uuid, $3, 'ADMIN', 'payroll', a.record_id, a.action, a.old_status, a.new_status, a.metadata
      FROM jsonb_to_recordset($1::jsonb) AS a(record_id text, action text, old_status text, new_status text, metadata jsonb)`,
    [JSON.stringify(audits), plan.actor.id, plan.actor.fullName]);
    const after = await capture(client);
    const allowed = new Set(['basic_earned', 'earnings_basis', 'status', 'net_pay', 'calculation_snapshot', 'approved_by', 'approved_at', 'updated_by', 'updated_at']);
    for (const original of before.payroll) {
      const current = after.payroll.find(row => row.id === original.id);
      const change = plan.rows.find((row: Row) => row.id === original.id);
      if (!current) throw new Error('Payroll disappeared.');
      if (!change) {
        const normalized = { ...current }; if (!('earnings_basis' in original)) delete normalized.earnings_basis;
        if (hash(original) !== hash(normalized)) throw new Error('Unrelated payroll changed.');
        continue;
      }
      for (const [key, value] of Object.entries(original)) {
        if (!allowed.has(key) && hash(current[key]) !== hash(value)) throw new Error('An unrelated financial component changed.');
      }
      if (current.basic_earned !== change.basicEarned || hash(current.earnings_basis) !== hash(change.earningsBasis)
        || current.status !== 'DRAFT' || current.net_pay !== null || current.calculation_snapshot !== null || current.approved_at !== null || current.approved_by !== null) {
        throw new Error('Post-update payroll verification failed.');
      }
    }
    if (before.payroll.length !== after.payroll.length) throw new Error('Payroll row count changed.');
    for (const table of Object.keys(before).filter(name => !['payroll', 'audit_log'].includes(name))) {
      if (hash(before[table]) !== hash(after[table])) throw new Error(`Unrelated table changed: ${table}`);
    }
    if (after.audit_log.length !== before.audit_log.length + audits.length) throw new Error('Audit count mismatch.');
    const verificationOnly = process.argv.includes('--verify-only');
    await client.query(verificationOnly ? 'ROLLBACK' : 'COMMIT');
    const evidence = { mode: verificationOnly ? 'VERIFIED_ROLLBACK' : 'APPLIED', ...plan.summary, auditEvents: audits.length, verifiedUnrelatedRecordsUnchanged: true,
      completedAt: new Date().toISOString(), beforeHashes: plan.sourceHashes, afterPayrollHash: hash(after.payroll) };
    await fs.writeFile(path.join(path.dirname(planPath), verificationOnly ? 'verification.json' : 'result.json'), JSON.stringify(evidence, null, 2));
    console.log(JSON.stringify(evidence));
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { client.release(); await pool.end(); }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
