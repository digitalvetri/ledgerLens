/**
 * Backup + restore-test building blocks, shared by the CLI scripts (scripts/backup.ts, scripts/restore-test.ts)
 * and the worker's scheduled `db-ops` jobs.
 *
 * Format: pg_dump (custom) → AES-256-GCM → `LLBK1 | iv(12) | ciphertext | tag(16)` stored at
 * `${BACKUP_BUCKET}/${BACKUP_PREFIX}<timestamp>.dump.enc`. Key: BACKUP_ENCRYPTION_KEY (32-byte base64), falling back
 * to ENCRYPTION_KEY. Nothing here ever logs or returns a connection string or key.
 */
import { spawn } from 'node:child_process';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DeleteObjectsCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import postgres from 'postgres';

const MAGIC = 'LLBK1';

export interface BackupConfig {
  bucket: string;
  prefix: string;
  retentionDays: number;
}

export function backupConfig(env: Record<string, string | undefined> = process.env): BackupConfig {
  const prefix = (env.BACKUP_PREFIX || 'db/').replace(/^\/+/, '');
  const days = Number(env.BACKUP_RETENTION_DAYS);
  return {
    bucket: env.BACKUP_BUCKET || `${env.S3_BUCKET ?? 'ledgerlens'}-backups`,
    prefix: prefix.endsWith('/') ? prefix : `${prefix}/`,
    retentionDays: Number.isFinite(days) && days >= 1 ? Math.floor(days) : 14,
  };
}

/** BACKUP_AUTO=weekly (live): a backup is also made by itself every week. Empty: only when an admin presses Run backup. */
export const weeklyBackup = (env: Record<string, string | undefined> = process.env) => env.BACKUP_AUTO === 'weekly';

let client: S3Client | undefined;
export function backupS3(): S3Client {
  client ??= new S3Client({
    endpoint: process.env.S3_ENDPOINT,
    region: process.env.S3_REGION ?? 'auto',
    forcePathStyle: true,
    credentials: { accessKeyId: process.env.S3_ACCESS_KEY ?? '', secretAccessKey: process.env.S3_SECRET_KEY ?? '' },
  });
  return client;
}

export const backupKey = () => {
  const k = Buffer.from(process.env.BACKUP_ENCRYPTION_KEY || process.env.ENCRYPTION_KEY || '', 'base64');
  if (k.length !== 32) throw new Error('Backup encryption key is missing or not 32 bytes (BACKUP_ENCRYPTION_KEY / ENCRYPTION_KEY)');
  return k;
};

/** Removes anything that looks like credentials from a message before it is stored, logged or emailed. */
export function redact(msg: string): string {
  return msg
    .replace(/(postgres(?:ql)?|redis|https?|smtp):\/\/[^\s@/]*@/gi, '$1://***@')
    .replace(/password[=:]\s*\S+/gi, 'password=***');
}

function run(cmd: string, args: string[], env?: NodeJS.ProcessEnv): Promise<{ stdout: Buffer; stderr: string; code: number | null }> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { env: env ?? process.env });
    const chunks: Buffer[] = [];
    let stderr = '';
    p.stdout.on('data', (c: Buffer) => chunks.push(c));
    p.stderr.on('data', (c: Buffer) => (stderr += c.toString()));
    p.on('error', (e) => reject(new Error(`${cmd} could not start (${(e as NodeJS.ErrnoException).code ?? e.message}). Is the PostgreSQL client installed?`)));
    p.on('close', (code) => resolve({ stdout: Buffer.concat(chunks), stderr, code }));
  });
}

/**
 * Passes the connection to pg_dump/pg_restore through PG* environment variables, not argv, so the password never
 * shows up in `ps` output or error messages.
 */
function pgEnv(url: string, database?: string): { env: NodeJS.ProcessEnv; db: string } {
  const u = new URL(url);
  const db = database ?? decodeURIComponent(u.pathname.replace(/^\//, ''));
  return {
    db,
    env: {
      ...process.env,
      PGHOST: u.hostname,
      PGPORT: u.port || '5432',
      PGUSER: decodeURIComponent(u.username),
      PGPASSWORD: decodeURIComponent(u.password),
      PGDATABASE: db,
      PGSSLMODE: u.searchParams.get('sslmode') ?? process.env.PGSSLMODE ?? 'prefer',
    },
  };
}

export async function pgDump(url: string): Promise<Buffer> {
  const { env, db } = pgEnv(url);
  const r = await run(process.env.PG_DUMP ?? 'pg_dump', ['--format=custom', '--no-owner', '--no-privileges', '--dbname', db], env);
  if (r.code !== 0) throw new Error(redact(`pg_dump exited ${r.code}: ${r.stderr.trim().slice(0, 800)}`));
  return r.stdout;
}

export function encryptBackup(dump: Buffer, key = backupKey()): Buffer {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  return Buffer.concat([Buffer.from(MAGIC), iv, c.update(dump), c.final(), c.getAuthTag()]);
}

export function decryptBackup(blob: Buffer, key = backupKey()): Buffer {
  if (blob.subarray(0, 5).toString() !== MAGIC) throw new Error('This file is not a Capnero backup');
  const iv = blob.subarray(5, 17);
  const d = createDecipheriv('aes-256-gcm', key, iv);
  d.setAuthTag(blob.subarray(blob.length - 16));
  return Buffer.concat([d.update(blob.subarray(17, blob.length - 16)), d.final()]);
}

export interface BackupObject {
  key: string;
  lastModified: Date;
  size: number;
}

/**
 * Which backups to delete: everything older than `retentionDays`, but never the newest backup — if backups stopped
 * working for two weeks, the last good copy must survive.
 */
export function selectBackupsToPrune(objects: BackupObject[], now: Date, retentionDays: number): BackupObject[] {
  if (!objects.length) return [];
  const cutoff = now.getTime() - retentionDays * 86_400_000;
  const newest = objects.reduce((a, b) => (b.lastModified > a.lastModified ? b : a));
  return objects.filter((o) => o !== newest && o.lastModified.getTime() < cutoff);
}

export async function listBackups(cfg = backupConfig()): Promise<BackupObject[]> {
  const out: BackupObject[] = [];
  let token: string | undefined;
  do {
    const r = await backupS3().send(new ListObjectsV2Command({ Bucket: cfg.bucket, Prefix: cfg.prefix, ContinuationToken: token }));
    for (const o of r.Contents ?? []) if (o.Key && o.LastModified) out.push({ key: o.Key, lastModified: o.LastModified, size: o.Size ?? 0 });
    token = r.IsTruncated ? r.NextContinuationToken : undefined;
  } while (token);
  return out.sort((a, b) => b.lastModified.getTime() - a.lastModified.getTime());
}

export interface BackupResult {
  key: string;
  bucket: string;
  dumpBytes: number;
  bytes: number;
  durationMs: number;
  pruned: string[];
  kept: number;
}

/** Dump → encrypt → upload → prune old copies. */
export async function runBackup(adminUrl: string, cfg = backupConfig(), now = new Date()): Promise<BackupResult> {
  const t0 = Date.now();
  const dump = await pgDump(adminUrl);
  const body = encryptBackup(dump);
  const key = `${cfg.prefix}${now.toISOString().replace(/[:.]/g, '-')}.dump.enc`;
  await backupS3().send(new PutObjectCommand({ Bucket: cfg.bucket, Key: key, Body: body, ContentType: 'application/octet-stream' }));
  const all = await listBackups(cfg);
  const old = selectBackupsToPrune(all, now, cfg.retentionDays);
  for (let i = 0; i < old.length; i += 1000) {
    await backupS3().send(new DeleteObjectsCommand({ Bucket: cfg.bucket, Delete: { Objects: old.slice(i, i + 1000).map((o) => ({ Key: o.key })) } }));
  }
  return { key, bucket: cfg.bucket, dumpBytes: dump.length, bytes: body.length, durationMs: Date.now() - t0, pruned: old.map((o) => o.key), kept: all.length - old.length };
}

export async function downloadBackup(key: string, cfg = backupConfig()): Promise<Buffer> {
  const r = await backupS3().send(new GetObjectCommand({ Bucket: cfg.bucket, Key: key }));
  return Buffer.from(await r.Body!.transformToByteArray());
}

/** The main tables compared after a restore. */
export const RESTORE_CHECK_TABLES = [
  'firms', 'memberships', 'clients', 'client_groups', 'captures', 'transactions', 'transaction_edits', 'entry_proofs',
  'bank_accounts', 'bank_statements', 'bank_lines', 'exports', 'audit_log',
] as const;

export interface RestoreTestResult {
  key: string;
  bytes: number;
  scratchDb: string;
  tables: { table: string; production: number; restored: number }[];
  ok: boolean;
  durationMs: number;
}

/**
 * Restores a superuser connection URL for creating/dropping the throwaway database. RESTORE_SUPERUSER_URL wins; in
 * development the default local `postgres` superuser is assumed.
 */
export function restoreSuperuserUrl(adminUrl: string): string {
  if (process.env.RESTORE_SUPERUSER_URL) return process.env.RESTORE_SUPERUSER_URL;
  if (process.env.APP_ENV === 'production') throw new Error('RESTORE_SUPERUSER_URL is not set — the restore test needs a user that can create databases');
  return adminUrl.replace(/\/\/[^@]+@/, '//postgres:postgres@');
}

async function countRows(sql: postgres.Sql, table: string): Promise<number> {
  try {
    const [r] = await sql.unsafe<{ n: number }[]>(`select count(*)::int as n from "${table}"`);
    return r?.n ?? 0;
  } catch {
    return -1; // table missing
  }
}

/** Restores one backup into a throwaway database, hands it to `use`, and always drops it again. The live database is never written to. */
export async function withRestoredBackup<T>(adminUrl: string, blob: Buffer, use: (restored: postgres.Sql, scratchDb: string) => Promise<T>): Promise<T> {
  const suUrl = restoreSuperuserUrl(adminUrl);
  const scratch = `ll_restore_${Date.now()}`;
  const file = join(tmpdir(), `${scratch}.dump`);
  const su = postgres(suUrl, { max: 1, onnotice: () => {}, connect_timeout: 10 });
  let restored: postgres.Sql | undefined;
  let created = false;
  try {
    await writeFile(file, decryptBackup(blob), { mode: 0o600 });
    await su.unsafe(`create database ${scratch}`);
    created = true;
    const target = new URL(suUrl);
    target.pathname = `/${scratch}`;
    const { env, db } = pgEnv(target.toString(), scratch);
    const r = await run(process.env.PG_RESTORE ?? 'pg_restore', ['--no-owner', '--no-privileges', '--dbname', db, file], env);
    // pg_restore exits 1 with "errors ignored on restore" for harmless things (e.g. a newer client's SET options).
    if (r.code !== 0 && !/errors ignored on restore/.test(r.stderr)) throw new Error(redact(`pg_restore exited ${r.code}: ${r.stderr.trim().slice(0, 800)}`));
    restored = postgres(target.toString(), { max: 1, onnotice: () => {}, connect_timeout: 10 });
    return await use(restored, scratch);
  } finally {
    await restored?.end({ timeout: 5 }).catch(() => {});
    if (created) await su.unsafe(`drop database if exists ${scratch} with (force)`).catch(() => {});
    await su.end({ timeout: 5 }).catch(() => {});
    await rm(file, { force: true });
  }
}

/**
 * Restore the newest backup into a throwaway database, compare row counts with production, then drop it.
 * ok = every table exists in the restored copy and no table that has rows in production came back empty.
 */
export async function runRestoreTest(adminUrl: string, cfg = backupConfig()): Promise<RestoreTestResult> {
  const t0 = Date.now();
  const [latest] = await listBackups(cfg);
  if (!latest) throw new Error('No backups found to test');
  const blob = await downloadBackup(latest.key, cfg);
  const prod = postgres(adminUrl, { max: 1, onnotice: () => {}, connect_timeout: 10 });
  try {
    return await withRestoredBackup(adminUrl, blob, async (restored, scratchDb) => {
      const tables: RestoreTestResult['tables'] = [];
      for (const t of RESTORE_CHECK_TABLES) tables.push({ table: t, production: await countRows(prod, t), restored: await countRows(restored, t) });
      const ok = tables.every((t) => t.production < 0 || (t.restored >= 0 && !(t.restored === 0 && t.production > 0)));
      return { key: latest.key, bytes: blob.length, scratchDb, tables, ok, durationMs: Date.now() - t0 };
    });
  } finally {
    await prod.end({ timeout: 5 }).catch(() => {});
  }
}

// ---------------------------------------------------------------- Excel copies (made on request, kept locked, gone after the download)

const EXCEL_PREFIX = 'excel/';
const excelKey = (name: string) => `${EXCEL_PREFIX}${name}.xlsx.enc`;

/** Keeps a finished Excel copy, encrypted like the backups, until it is downloaded. Copies nobody fetched for a day go. */
export async function saveExcelCopy(name: string, xlsx: Buffer, cfg = backupConfig(), now = new Date()): Promise<void> {
  const old = (await listBackups({ ...cfg, prefix: EXCEL_PREFIX })).filter((o) => o.lastModified.getTime() < now.getTime() - 86_400_000);
  for (const o of old) await backupS3().send(new DeleteObjectsCommand({ Bucket: cfg.bucket, Delete: { Objects: [{ Key: o.key }] } }));
  await backupS3().send(new PutObjectCommand({ Bucket: cfg.bucket, Key: excelKey(name), Body: encryptBackup(xlsx), ContentType: 'application/octet-stream' }));
}

/** The Excel copy, unlocked; it is removed from the storage at the same time. Null when there is none. */
export async function takeExcelCopy(name: string, cfg = backupConfig()): Promise<Buffer | null> {
  const blob = await downloadBackup(excelKey(name), cfg).catch((e: Error) => {
    if (e.name === 'NoSuchKey') return null;
    throw e;
  });
  if (!blob) return null;
  const xlsx = decryptBackup(blob);
  await backupS3().send(new DeleteObjectsCommand({ Bucket: cfg.bucket, Delete: { Objects: [{ Key: excelKey(name) }] } }));
  return xlsx;
}
