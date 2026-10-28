/**
 * Nightly encrypted backup (§15): pg_dump (custom format) → AES-256-GCM → `${S3_BUCKET}-backups/db/<ts>.dump.enc`,
 * then prunes objects older than 30 days. Key: BACKUP_ENCRYPTION_KEY (32-byte base64), falls back to ENCRYPTION_KEY.
 *   pnpm --filter @ledgerlens/db exec tsx scripts/backup.ts
 */
import { spawn } from 'node:child_process';
import { createCipheriv, randomBytes } from 'node:crypto';
import { DeleteObjectsCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';

export const s3 = new S3Client({ endpoint: process.env.S3_ENDPOINT, region: process.env.S3_REGION, forcePathStyle: true, credentials: { accessKeyId: process.env.S3_ACCESS_KEY!, secretAccessKey: process.env.S3_SECRET_KEY! } });
export const BUCKET = `${process.env.S3_BUCKET}-backups`;
export const key = () => Buffer.from(process.env.BACKUP_ENCRYPTION_KEY ?? process.env.ENCRYPTION_KEY!, 'base64');

function pgDump(url: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const p = spawn(process.env.PG_DUMP ?? 'pg_dump', ['--format=custom', '--no-owner', '--no-privileges', url]);
    const chunks: Buffer[] = [];
    let err = '';
    p.stdout.on('data', (c) => chunks.push(c));
    p.stderr.on('data', (c) => (err += c));
    p.on('close', (code) => (code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error(`pg_dump exited ${code}: ${err}`))));
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const t0 = Date.now();
  const dump = await pgDump(process.env.DATABASE_ADMIN_URL!);
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(), iv);
  const body = Buffer.concat([Buffer.from('LLBK1'), iv, c.update(dump), c.final(), c.getAuthTag()]);
  const name = `db/${new Date().toISOString().replace(/[:.]/g, '-')}.dump.enc`;
  await s3.send(new PutObjectCommand({ Bucket: BUCKET, Key: name, Body: body }));
  const cutoff = Date.now() - 30 * 86_400_000;
  const list = await s3.send(new ListObjectsV2Command({ Bucket: BUCKET, Prefix: 'db/' }));
  const old = (list.Contents ?? []).filter((o) => o.LastModified && o.LastModified.getTime() < cutoff).map((o) => ({ Key: o.Key! }));
  if (old.length) await s3.send(new DeleteObjectsCommand({ Bucket: BUCKET, Delete: { Objects: old } }));
  console.log(`backup ${name}: ${dump.length} bytes dump → ${body.length} bytes encrypted in ${Date.now() - t0} ms; pruned ${old.length} older than 30 days`);
}
