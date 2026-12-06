/** Correct the contribution basis on unpaid attendance-policy payrolls.
 * --backup=<private database.json> --month=YYYY-MM: read-only plan by default.
 * --verify-only tests the complete transaction and rolls back; --apply commits.
 * Only affected, unpaid approved payrolls are reopened. Other money fields stay intact.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import dotenv from 'dotenv';
import { Pool, types } from 'pg';
import { computeNetPayroll } from '../src/lib/utils/payroll-calculation';
import { socialSecurityApplies } from '../src/lib/utils/social-security';

type Row = Record<string, any>;
const canonical = (v: any): any => v && typeof v === 'object'
  ? Array.isArray(v) ? v.map(canonical) : Object.fromEntries(Object.keys(v).sort().map(k => [k, canonical(v[k])])) : v;
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(canonical(JSON.parse(JSON.stringify(value))))).digest('hex');
const arg = (name: string) => process.argv.find(v => v.startsWith(`--${name}=`))?.slice(name.length + 3);
const identifier = (name: string) => 'public."' + name.replace(/"/g, '""') + '"';
const same = (a: number, b: number) => Math.abs(a - b) < 0.0005;

async function main() {
  const backupPath = arg('backup'), month = arg('month');
  if (!backupPath || !month || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('Supply --backup and --month=YYYY-MM.');
  const original: Record<string, Row[]> = JSON.parse(await fs.readFile(backupPath, 'utf8'));
  const rows = original.payroll.filter(p => p.period_start === month + '-01' && p.earnings_basis?.policy === 'ACTUAL_ATTENDANCE_14'
    && ['DRAFT', 'APPROVED'].includes(p.status));
  const plans = rows.map(row => {
    const emp = original.employees.find(e => e.id === row.employee_id);
    const n = (key: string) => Number(row[key] ?? 0);
    const registered = socialSecurityApplies({ socialSecurityRegistered: emp?.social_security_registered,
      socialSecurityRegistrationDate: emp?.social_security_registration_date }, row.period_end);
    const calculation = computeNetPayroll({ employmentType: emp?.employment_type, earningsBasis: row.earnings_basis, basicEarned: n('basic_earned'),
      allowancesEarned: n('allowances_earned'), deliveryAllowance: n('delivery_allowance'), gratuities: n('gratuities'), otHours: n('ot_hours'), otRate: n('ot_rate'),
      otherAdditions: n('other_additions'), unpaidDays: n('unpaid_days'), unpaidDayRate: n('unpaid_day_rate'), lateMinutes: n('late_minutes'),
      lateDeduction: n('late_deduction'), earlyDepartureMinutes: n('early_departure_minutes'), earlyDepartureDeduction: n('early_departure_deduction'),
      otherDeductions: n('other_deductions'), loanDeduction: n('loan_deduction'), socialSecurityRegistered: registered });
    const frozen = row.status === 'APPROVED' ? row.calculation_snapshot?.calculation : null;
    const previousContribution = frozen?.socialSecurityDeduction ?? (registered ? Math.round(calculation.attendanceEarnings * 0.075 * 1000) / 1000 : 0);
    const difference = Math.round((calculation.socialSecurityDeduction - previousContribution) * 1000) / 1000;
    if (difference < 0) throw new Error('A registration or salary change requires separate review.');
    if (difference > 0 && row.status === 'APPROVED') {
      if (!frozen || row.net_pay === null || !same(calculation.grossPay, Number(frozen.grossPay))
        || !same(calculation.totalDeductions, Number(frozen.totalDeductions) + difference)
        || !same(calculation.netPreview, n('net_pay') - difference)) throw new Error('A financial difference beyond the social security correction was detected.');
    }
    return { id: row.id, original: row, calculation, previousContribution, difference };
  });
  const changes = plans.filter(row => row.difference > 0);
  if (!changes.length) throw new Error('No affected unpaid payrolls.');
  for (const change of changes) {
    if (change.original.paid_at || change.original.payment_reference || original.repayments.some(r => r.payroll_id === change.id && r.status === 'PAID')) {
      throw new Error('Payment evidence prevents reopening.');
    }
  }
  const summary = { month, checkedUnpaidPayrolls: rows.length, correctedPayrolls: changes.length,
    reopenedApproved: changes.filter(c => c.original.status === 'APPROVED').length,
    existingDrafts: changes.filter(c => c.original.status === 'DRAFT').length,
    negativeNetDrafts: changes.filter(c => c.calculation.netPreview < 0).length };
  const directory = path.dirname(backupPath);
  await fs.writeFile(path.join(directory, 'social-security-plan.json'), JSON.stringify({ summary, changes }, null, 2));
  if (!process.argv.includes('--apply') && !process.argv.includes('--verify-only')) {
    console.log(JSON.stringify({ mode: 'READ_ONLY_PLAN', ...summary })); return;
  }
  const actor = original.users.find(u => u.role === 'ADMIN' && u.active);
  if (!actor) throw new Error('No active administrator.');
  const env = dotenv.parse(await fs.readFile('.env.local'));
  const pool = new Pool({ connectionString: env.DATABASE_URL, ssl: /supabase|pooler/.test(env.DATABASE_URL || '') ? { rejectUnauthorized: false } : undefined,
    types: { getTypeParser(oid: number, format: any) { return oid === 1082 ? (v: string) => v : types.getTypeParser(oid, format); } } });
  const client = await pool.connect();
  const capture = async () => {
    const data: Record<string, Row[]> = {};
    for (const name of Object.keys(original)) data[name] = (await client.query(`SELECT * FROM ${identifier(name)} ORDER BY id`)).rows;
    return data;
  };
  try {
    await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
    await client.query("SET LOCAL lock_timeout = '10s'");
    await client.query(`LOCK TABLE ${Object.keys(original).map(identifier).join(', ')} IN SHARE ROW EXCLUSIVE MODE`);
    const before = await capture();
    for (const name of Object.keys(original).filter(n => n !== 'audit_log')) {
      if (hash(original[name]) !== hash(before[name])) throw new Error('Data changed since backup. Capture and review a fresh backup.');
    }
    await fs.writeFile(path.join(directory, 'immediate-before-social-security.json'), JSON.stringify(before));
    const result = await client.query(`UPDATE public.payroll SET status = 'DRAFT', net_pay = NULL, calculation_snapshot = NULL,
      approved_by = NULL, approved_at = NULL, updated_by = $2::uuid, updated_at = NOW()
      WHERE id = ANY($1::uuid[]) AND status IN ('DRAFT','APPROVED') AND paid_at IS NULL RETURNING id`, [changes.map(c => c.id), actor.id]);
    if (result.rowCount !== changes.length) throw new Error('Updated row count mismatch.');
    const events = changes.flatMap(change => {
      const metadata = { reason: 'بتوجيه مدير النظام: الضمان 7.5% من الأساسي الثابت؛ فك اعتماد كشوف نوفمبر المتأثرة للمراجعة.', executor: 'Codex maintenance', month,
        previousContribution: change.previousContribution, correctedContribution: change.calculation.socialSecurityDeduction,
        newNetPreview: change.calculation.netPreview, previousNetPay: change.original.net_pay, previousApprovedBy: change.original.approved_by,
        previousApprovedAt: change.original.approved_at, previousCalculationSnapshot: change.original.calculation_snapshot };
      return [ ...(change.original.status === 'APPROVED' ? [{ id: change.id, action: 'UNAPPROVE_PAYROLL', status: 'APPROVED', metadata }] : []),
        { id: change.id, action: 'CORRECT_SOCIAL_SECURITY_BASIS', status: change.original.status, metadata } ];
    });
    await client.query(`INSERT INTO public.audit_log (actor_id, actor_name, actor_role, table_name, record_id, action, old_status, new_status, metadata)
      SELECT $2::uuid, $3, 'ADMIN', 'payroll', e.id, e.action, e.status, 'DRAFT', e.metadata
      FROM jsonb_to_recordset($1::jsonb) AS e(id text, action text, status text, metadata jsonb)`, [JSON.stringify(events), actor.id, actor.full_name]);
    const after = await capture();
    const allowed = new Set(['status','net_pay','calculation_snapshot','approved_by','approved_at','updated_by','updated_at']);
    for (const old of before.payroll) {
      const current = after.payroll.find(p => p.id === old.id), changed = changes.some(c => c.id === old.id);
      if (!current) throw new Error('Payroll missing.');
      for (const [key, value] of Object.entries(old)) {
        if ((!changed || !allowed.has(key)) && hash(value) !== hash(current[key])) throw new Error('An unrelated payroll field changed.');
      }
      if (changed && (current.status !== 'DRAFT' || current.net_pay !== null || current.calculation_snapshot !== null || current.approved_by !== null || current.approved_at !== null)) {
        throw new Error('Reopened payroll verification failed.');
      }
    }
    if (before.payroll.length !== after.payroll.length) throw new Error('Payroll count changed.');
    for (const name of Object.keys(before).filter(n => !['payroll','audit_log'].includes(n))) {
      if (hash(before[name]) !== hash(after[name])) throw new Error('An unrelated table changed.');
    }
    if (after.audit_log.length !== before.audit_log.length + events.length) throw new Error('Audit count mismatch.');
    const verifyOnly = process.argv.includes('--verify-only');
    await client.query(verifyOnly ? 'ROLLBACK' : 'COMMIT');
    const evidence = { mode: verifyOnly ? 'VERIFIED_ROLLBACK' : 'APPLIED', ...summary, auditEvents: events.length,
      verifiedOtherFinancialFieldsUnchanged: true, completedAt: new Date().toISOString(), afterPayrollHash: hash(after.payroll) };
    await fs.writeFile(path.join(directory, verifyOnly ? 'social-security-verification.json' : 'social-security-result.json'), JSON.stringify(evidence, null, 2));
    console.log(JSON.stringify(evidence));
  } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
  finally { client.release(); await pool.end(); }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
