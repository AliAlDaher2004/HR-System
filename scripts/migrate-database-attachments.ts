// One-time additive migration. Keeps original files and verifies every imported byte.
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import dotenv from 'dotenv';
import { Pool } from 'pg';

const root = process.cwd();
const buckets = ['employee-documents', 'contracts', 'leave-attachments', 'payslips'];
const sha = (value: Buffer | string) => crypto.createHash('sha256').update(value).digest('hex');
const mime: Record<string, string> = { '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };

async function inventory(directory: string): Promise<string[]> {
  const entries = await fs.readdir(directory, { withFileTypes: true }).catch((error: any) => {
    if (error.code === 'ENOENT') return []; throw error;
  });
  const files: string[] = [];
  for (const entry of entries) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await inventory(target));
    else if (entry.isFile()) files.push(target);
  }
  return files;
}

async function main() {
  const env = dotenv.parse(await fs.readFile(path.join(root, '.env.local')));
  if (!env.DATABASE_URL) throw new Error('Connected database is not configured.');
  const backupDirectory = path.join('C:/HR CODEX/backups', 'before-database-files-' + new Date().toISOString().replace(/[:.]/g, '-'));
  await fs.mkdir(backupDirectory, { recursive: true });
  const pool = new Pool({ connectionString: env.DATABASE_URL, ssl: { rejectUnauthorized: false }, connectionTimeoutMillis: 10000 });
  const client = await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const { rows: tables } = await client.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename");
    const backup: Record<string, any[]> = {};
    for (const { tablename } of tables) {
      backup[tablename] = (await client.query('SELECT * FROM public."' + tablename.replace(/"/g, '""') + '" ORDER BY id')).rows;
    }
    await client.query('COMMIT');
    await fs.writeFile(path.join(backupDirectory, 'database.json'), JSON.stringify(backup));
    const sourceDirectory = path.join(root, 'storage/private');
    if ((await fs.stat(sourceDirectory).catch(() => null))?.isDirectory()) {
      await fs.cp(sourceDirectory, path.join(backupDirectory, 'private-files'), { recursive: true, errorOnExist: true, force: false });
    }
    const financialBaseline = (await client.query("SELECT to_jsonb(p) - 'calculation_snapshot' AS data FROM public.payroll p ORDER BY id")).rows;
    const baselineHash = sha(JSON.stringify(financialBaseline));
    const files: Array<{ bucket: string; objectPath: string; content: Buffer; contentType: string; hash: string }> = [];
    for (const bucket of buckets) {
      const directory = path.join(sourceDirectory, bucket);
      for (const file of await inventory(directory)) {
        const content = await fs.readFile(file);
        if (content.length > 10485760) throw new Error('An existing attachment exceeds the 10 MB database file limit.');
        files.push({ bucket, objectPath: path.relative(directory, file).replace(/\\/g, '/'), content,
          contentType: mime[path.extname(file).toLowerCase()] || 'application/octet-stream', hash: sha(content) });
      }
    }
    await client.query('BEGIN');
    await client.query(await fs.readFile(path.join(root, 'src/db/migrations/0003_payroll_snapshots_and_database_files.sql'), 'utf8'));
    let imported = 0;
    for (const file of files) {
      const inserted = await client.query('INSERT INTO public.private_files(bucket, object_path, content_type, size_bytes, sha256, content) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(bucket, object_path) DO NOTHING RETURNING id',
        [file.bucket, file.objectPath, file.contentType, file.content.length, file.hash, file.content]);
      imported += inserted.rowCount || 0;
      const { rows: [stored] } = await client.query('SELECT content, sha256 FROM public.private_files WHERE bucket=$1 AND object_path=$2', [file.bucket, file.objectPath]);
      if (stored.sha256 !== file.hash || sha(stored.content) !== file.hash) throw new Error('Attachment integrity check failed; rolling back.');
    }
    const after = (await client.query("SELECT to_jsonb(p) - 'calculation_snapshot' AS data FROM public.payroll p ORDER BY id")).rows;
    if (sha(JSON.stringify(after)) !== baselineHash) throw new Error('Payroll preservation check failed; rolling back.');
    const references: Array<{ bucket: string; filePath: string }> = [];
    for (const employee of backup.employees || []) for (const key of ['identity_image_front', 'identity_image_back']) {
      if (employee[key]) references.push({ bucket: buckets[0], filePath: employee[key] });
    }
    for (const document of backup.documents || []) if (document.file_path) references.push({ bucket: buckets[0], filePath: document.file_path });
    for (const warning of backup.warnings || []) if (warning.attachment_path) references.push({ bucket: buckets[0], filePath: warning.attachment_path });
    for (const leave of backup.leave_requests || []) if (leave.attachment) references.push({ bucket: buckets[2], filePath: leave.attachment });
    for (const contract of backup.contracts || []) if (contract.file_url) references.push({ bucket: buckets[1], filePath: contract.file_url });
    let unresolvedReferences = 0;
    for (const reference of references) {
      const key = reference.filePath.replace(/\\/g, '/').replace(new RegExp('^' + reference.bucket + '/'), '');
      const match = await client.query('SELECT id FROM public.private_files WHERE bucket=$1 AND object_path IN ($2,$3) LIMIT 1', [reference.bucket, key, path.posix.basename(key)]);
      if (!match.rowCount) unresolvedReferences++;
    }
    if (unresolvedReferences) throw new Error(`${unresolvedReferences} referenced attachment(s) are unavailable locally; migration rolled back.`);
    await client.query('COMMIT');
    const result = { backupDirectory, backedUpTables: tables.length, importedFiles: imported, verifiedFiles: files.length,
      verifiedAttachmentReferences: references.length, unresolvedReferences, existingPayrollValuesUnchanged: true, originalFilesRetained: true };
    await fs.writeFile(path.join(backupDirectory, 'migration-result.json'), JSON.stringify(result, null, 2));
    await fs.writeFile('C:/HR CODEX/database-files-migration-result.json', JSON.stringify(result, null, 2));
    console.log(JSON.stringify(result));
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release(); await pool.end();
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
