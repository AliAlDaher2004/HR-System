import { getDb, schema } from '../../db';
import { and, eq } from 'drizzle-orm';
import path from 'node:path';
import crypto from 'node:crypto';

export const PRIVATE_BUCKETS = { DOCUMENTS: 'employee-documents', CONTRACTS: 'contracts', LEAVE: 'leave-attachments', PAYSLIPS: 'payslips' } as const;
export type PrivateBucket = typeof PRIVATE_BUCKETS[keyof typeof PRIVATE_BUCKETS];
const MAX_FILE_SIZE = 10 * 1024 * 1024;
const ALLOWED_MIME_TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document'];

function objectPath(bucket: PrivateBucket, value: string): string {
  if (!Object.values(PRIVATE_BUCKETS).includes(bucket)) throw new Error('مجلد المرفق غير صالح.');
  let normalized = value.replace(/\\/g, '/');
  if (normalized.startsWith(bucket + '/')) normalized = normalized.slice(bucket.length + 1);
  if (!normalized || normalized.length > 1000 || normalized.startsWith('/') || normalized.split('/').some(p => !p || p === '.' || p === '..')) throw new Error('مسار المرفق غير صالح.');
  return normalized;
}

export async function uploadPrivateFile(bucket: PrivateBucket, fileRelativePath: string, buffer: Buffer, contentType: string): Promise<{ success: boolean; path: string; error?: string }> {
  if (buffer.length > MAX_FILE_SIZE) return { success: false, path: '', error: 'حجم الملف يتجاوز الحد الأقصى المسموح به (10 ميغابايت).' };
  if (!ALLOWED_MIME_TYPES.includes(contentType)) return { success: false, path: '', error: 'نوع الملف غير مدعوم.' };
  try {
    const key = objectPath(bucket, fileRelativePath);
    const values = { bucket, objectPath: key, contentType, sizeBytes: buffer.length,
      sha256: crypto.createHash('sha256').update(buffer).digest('hex'), content: buffer };
    await getDb().insert(schema.privateFiles).values(values).onConflictDoUpdate({
      target: [schema.privateFiles.bucket, schema.privateFiles.objectPath], set: { ...values, updatedAt: new Date() },
    });
    return { success: true, path: `${bucket}/${key}` };
  } catch {
    return { success: false, path: '', error: 'تعذر حفظ المرفق في قاعدة البيانات. لم يتم حفظ نسخة محلية بديلة.' };
  }
}

export async function readPrivateFile(bucket: PrivateBucket, filePath: string) {
  const key = objectPath(bucket, filePath);
  const db = getDb();
  const find = async (value: string) => (await db.select().from(schema.privateFiles).where(and(
    eq(schema.privateFiles.bucket, bucket), eq(schema.privateFiles.objectPath, value))).limit(1))[0];
  // Old local uploads flattened directory names; keep their saved references working.
  return await find(key) || (path.posix.basename(key) !== key ? await find(path.posix.basename(key)) : null);
}

export async function getSignedDownloadUrl(bucket: PrivateBucket, filePath: string, expiresInSeconds = 300): Promise<{ signedUrl: string | null; error?: string }> {
  try {
    const key = objectPath(bucket, filePath);
    const [file] = await getDb().select({ id: schema.privateFiles.id }).from(schema.privateFiles).where(and(
      eq(schema.privateFiles.bucket, bucket), eq(schema.privateFiles.objectPath, key))).limit(1);
    const legacy = !file && path.posix.basename(key) !== key ? await getDb().select({ id: schema.privateFiles.id }).from(schema.privateFiles).where(and(
      eq(schema.privateFiles.bucket, bucket), eq(schema.privateFiles.objectPath, path.posix.basename(key)))).limit(1) : [];
    if (!file && !legacy.length) return { signedUrl: null, error: 'الملف المطلوب غير موجود' };
    const expiresAt = Date.now() + expiresInSeconds * 1000;
    const secretKey = process.env.SUPABASE_SERVICE_ROLE_KEY || 'local-secure-salt-2026';
    const signature = crypto.createHmac('sha256', secretKey).update(`${bucket}:${key}:${expiresAt}`).digest('hex');
    const token = Buffer.from(JSON.stringify({ bucket, filePath: key, expiresAt, signature })).toString('base64url');
    return { signedUrl: `/api/storage/download?token=${token}` };
  } catch {
    return { signedUrl: null, error: 'تعذر قراءة المرفق من قاعدة البيانات.' };
  }
}
