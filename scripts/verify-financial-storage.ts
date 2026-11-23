// Read-only verification of the connected database and locally running application.
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import dotenv from 'dotenv';
import { sql } from 'drizzle-orm';

async function main() {
  dotenv.config({ path: '.env.local', quiet: true });
  process.env.USE_PGLITE = 'false';
  const { getDb, schema } = await import('../src/db');
  const { getSignedDownloadUrl } = await import('../src/lib/supabase/storage');
  const { getPayrolls } = await import('../src/lib/services/payroll-service');
  const migration = JSON.parse(await fs.readFile('C:/HR CODEX/database-files-migration-result.json', 'utf8'));
  const backup = JSON.parse(await fs.readFile(path.join(migration.backupDirectory, 'database.json'), 'utf8'));
  const db = getDb();
  const current = (await db.execute(sql`SELECT * FROM public.payroll ORDER BY id`)).rows;
  if (current.length !== backup.payroll.length) throw new Error('Payroll count differs from the backup.');
  for (let i = 0; i < current.length; i++) {
    for (const key of Object.keys(backup.payroll[i])) {
      if (key === 'calculation_snapshot') continue;
      const normalize = (value: any) => {
        if (value && key.endsWith('_at')) return new Date(value).toISOString();
        if (value && ['period_start', 'period_end'].includes(key) && !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
          return new Intl.DateTimeFormat('en-CA', { timeZone: backup.settings[0]?.timezone || 'Asia/Amman' }).format(new Date(value));
        }
        return value;
      };
      if (JSON.stringify(normalize(current[i][key])) !== JSON.stringify(normalize(backup.payroll[i][key]))) throw new Error('An existing payroll field changed: ' + key);
    }
  }
  const actor = { id: '', email: '', fullName: '', active: true, role: 'ADMIN' as const };
  const views = await getPayrolls(actor);
  for (const record of current) {
    if (record.status === 'APPROVED' || record.status === 'PAID') {
      if (views.find((v: any) => v.id === record.id)?.netPay !== record.net_pay) throw new Error('A finalized payment view differs from the stored amount.');
    }
  }
  const files = await db.select({ bucket: schema.privateFiles.bucket, objectPath: schema.privateFiles.objectPath,
    sizeBytes: schema.privateFiles.sizeBytes, sha256: schema.privateFiles.sha256 }).from(schema.privateFiles);
  let downloadsVerified = 0;
  for (const file of files) {
    const { signedUrl } = await getSignedDownloadUrl(file.bucket, file.objectPath);
    if (!signedUrl) throw new Error('Could not create attachment download link.');
    const response = await fetch('http://127.0.0.1:3000' + signedUrl);
    const content = Buffer.from(await response.arrayBuffer());
    if (response.status !== 200 || content.length !== file.sizeBytes || crypto.createHash('sha256').update(content).digest('hex') !== file.sha256) throw new Error('Database attachment download verification failed.');
    downloadsVerified++;
  }
  const login = await fetch('http://127.0.0.1:3000/login');
  if (login.status !== 200) throw new Error('Local application is not responding.');
  const result = { loginHttpStatus: login.status, verifiedPayrollRecords: current.length,
    existingPayrollValuesUnchanged: true, displayedFinalizedNetMatchesSaved: true, databaseAttachments: files.length, downloadsVerified };
  await fs.writeFile('C:/HR CODEX/financial-storage-verification.json', JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result));
}
main().then(() => process.exit(0)).catch(error => { console.error(error.message); process.exit(1); });
