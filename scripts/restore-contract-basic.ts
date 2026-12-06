/** Restore contract basic for attendance-policy rows without changing earned pay.
 * Default is read-only; --apply commits, --verify-only exercises then rolls back.
 * Supply --backup=<private database.json> captured immediately before correction.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import dotenv from 'dotenv';
import { Pool, types } from 'pg';
import { attendanceBasic } from '../src/lib/utils/payroll-earnings';

type Row = Record<string, any>;
const canonical = (value: any): any => value && typeof value === 'object'
  ? Array.isArray(value) ? value.map(canonical) : Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(canonical(JSON.parse(JSON.stringify(value))))).digest('hex');
const arg = (name: string) => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3);
const identifier = (name: string) => 'public."' + name.replace(/"/g, '""') + '"';

async function main() {
  const backupPath = arg('backup');
  if (!backupPath) throw new Error('Supply a private --backup=database.json');
  const original: Record<string, Row[]> = JSON.parse(await fs.readFile(backupPath, 'utf8'));
  const month = arg('month');
  if (!month || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('Supply --month=YYYY-MM');
  const targets = original.payroll.filter(row => row.period_start === month + '-01' && row.earnings_basis?.policy === 'ACTUAL_ATTENDANCE_14');
  if (!targets.length) throw new Error('No attendance-policy payrolls to correct.');
  const changes = targets.flatMap(row => {
    const contract = original.contracts.find(item => item.id === row.contract_id && item.employee_id === row.employee_id);
    const basic = Number(contract?.monthly_basic);
    if (!contract || !Number.isFinite(basic) || basic !== row.earnings_basis.monthlyBasic) {
      throw new Error('Contract salary and payroll salary basis disagree; no changes allowed.');
    }
    return row.basic_earned === basic.toFixed(3) ? [] : [{ id: row.id, basic_earned: basic.toFixed(3), original: row,
      attendanceEarnings: attendanceBasic(row.earnings_basis).toFixed(3) }];
  });
  const summary = { month, checkedPayrolls: targets.length, correctedBasicFields: changes.length,
    changedNetPay: 0, changedStatuses: 0, changedAttendanceEarnings: 0 };
  if (!process.argv.includes('--apply') && !process.argv.includes('--verify-only')) {
    console.log(JSON.stringify({ mode: 'READ_ONLY_PLAN', ...summary }));
    return;
  }
  const actor = original.users.find(row => row.role === 'ADMIN' && row.active);
  if (!actor) throw new Error('No active administrator.');
  const env = dotenv.parse(await fs.readFile('.env.local'));
  const pool = new Pool({ connectionString: env.DATABASE_URL, ssl: /supabase|pooler/.test(env.DATABASE_URL || '') ? { rejectUnauthorized: false } : undefined,
    types: { getTypeParser(oid: number, format: any) { return oid === 1082 ? (value: string) => value : types.getTypeParser(oid, format); } } });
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
    for (const name of Object.keys(original).filter(name => name !== 'audit_log')) {
      if (hash(original[name]) !== hash(before[name])) throw new Error('Data changed after backup. Capture and review a fresh backup.');
    }
    await fs.writeFile(path.join(path.dirname(backupPath), 'immediate-before-basic-correction.json'), JSON.stringify(before));
    const result = await client.query(`UPDATE public.payroll p SET basic_earned = c.basic_earned, updated_by = $2::uuid, updated_at = NOW()
      FROM jsonb_to_recordset($1::jsonb) AS c(id uuid, basic_earned numeric) WHERE p.id = c.id RETURNING p.id`,
    [JSON.stringify(changes.map(({ id, basic_earned }) => ({ id, basic_earned }))), actor.id]);
    if (result.rowCount !== changes.length) throw new Error('Updated count mismatch.');
    const events = changes.map(change => ({ record_id: change.id, status: change.original.status, metadata: {
      reason: 'بتوجيه مدير النظام: تثبيت راتب العقد في الأساسي وفصل أجر الأيام المستحقة عنه دون تغيير الصافي أو حالة الكشف.',
      executor: 'Codex maintenance', previousBasic: change.original.basic_earned, contractBasic: change.basic_earned,
      attendanceEarnings: change.attendanceEarnings, month,
    } }));
    await client.query(`INSERT INTO public.audit_log (actor_id, actor_name, actor_role, table_name, record_id, action, old_status, new_status, metadata)
      SELECT $2::uuid, $3, 'ADMIN', 'payroll', e.record_id, 'RESTORE_CONTRACT_BASIC', e.status, e.status, e.metadata
      FROM jsonb_to_recordset($1::jsonb) AS e(record_id text, status text, metadata jsonb)`, [JSON.stringify(events), actor.id, actor.full_name]);
    const after = await capture();
    const allowed = new Set(['basic_earned', 'updated_at', 'updated_by']);
    for (const oldRow of before.payroll) {
      const current = after.payroll.find(row => row.id === oldRow.id);
      const change = changes.find(row => row.id === oldRow.id);
      if (!current) throw new Error('Payroll missing.');
      if (!change && hash(oldRow) !== hash(current)) throw new Error('An unrelated payroll changed.');
      for (const [key, value] of Object.entries(oldRow)) {
        if (!change || !allowed.has(key)) {
          if (hash(value) !== hash(current[key])) throw new Error('A protected payroll field changed.');
        }
      }
      if (change && (current.basic_earned !== change.basic_earned || attendanceBasic(current.earnings_basis).toFixed(3) !== change.attendanceEarnings)) {
        throw new Error('Basic or earned amount verification failed.');
      }
    }
    if (before.payroll.length !== after.payroll.length) throw new Error('Payroll count changed.');
    for (const name of Object.keys(before).filter(name => !['payroll', 'audit_log'].includes(name))) {
      if (hash(before[name]) !== hash(after[name])) throw new Error('An unrelated table changed.');
    }
    if (after.audit_log.length !== before.audit_log.length + events.length) throw new Error('Audit count mismatch.');
    const verifyOnly = process.argv.includes('--verify-only');
    await client.query(verifyOnly ? 'ROLLBACK' : 'COMMIT');
    const evidence = { mode: verifyOnly ? 'VERIFIED_ROLLBACK' : 'APPLIED', ...summary, verifiedUnrelatedFieldsUnchanged: true,
      auditEvents: events.length, completedAt: new Date().toISOString(), afterPayrollHash: hash(after.payroll) };
    await fs.writeFile(path.join(path.dirname(backupPath), verifyOnly ? 'basic-correction-verification.json' : 'basic-correction-result.json'), JSON.stringify(evidence, null, 2));
    console.log(JSON.stringify(evidence));
  } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
  finally { client.release(); await pool.end(); }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
