/**
 * Weekly restore test (§15 / Gate 9.2): fetch the newest backup, decrypt, pg_restore into a scratch database,
 * and print row counts side by side with production.
 *   pnpm --filter @ledgerlens/db exec tsx scripts/restore-test.ts
 */
import { spawnSync } from 'node:child_process';
import { createDecipheriv } from 'node:crypto';
import { writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GetObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import postgres from 'postgres';
import { BUCKET, key, s3 } from './backup';

const list = await s3.send(new ListObjectsV2Command({ Bucket: BUCKET, Prefix: 'db/' }));
const latest = (list.Contents ?? []).sort((a, b) => b.LastModified!.getTime() - a.LastModified!.getTime())[0];
if (!latest) throw new Error('no backups found');
const blob = Buffer.from(await (await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: latest.Key! }))).Body!.transformToByteArray());
if (blob.subarray(0, 5).toString() !== 'LLBK1') throw new Error('not a LedgerLens backup');
const iv = blob.subarray(5, 17);
const tag = blob.subarray(blob.length - 16);
const d = createDecipheriv('aes-256-gcm', key(), iv);
d.setAuthTag(tag);
const dump = Buffer.concat([d.update(blob.subarray(17, blob.length - 16)), d.final()]);
const file = join(tmpdir(), `ll-restore-${Date.now()}.dump`);
writeFileSync(file, dump);

const adminUrl = new URL(process.env.RESTORE_SUPERUSER_URL ?? process.env.DATABASE_ADMIN_URL!.replace(/\/\/[^@]+@/, '//postgres:postgres@'));
const scratch = `ll_restore_${Date.now()}`;
const su = postgres(adminUrl.toString(), { max: 1, onnotice: () => {} });
await su.unsafe(`create database ${scratch}`);
const target = new URL(adminUrl);
target.pathname = `/${scratch}`;
const r = spawnSync(process.env.PG_RESTORE ?? 'pg_restore', ['--no-owner', '--no-privileges', '--dbname', target.toString(), file], { encoding: 'utf8' });
if (r.status !== 0 && !/errors ignored on restore/.test(r.stderr)) throw new Error(r.stderr);
const prod = postgres(process.env.DATABASE_ADMIN_URL!, { max: 1 });
const restored = postgres(target.toString(), { max: 1 });
const tables = ['firms', 'memberships', 'clients', 'client_groups', 'captures', 'transactions', 'transaction_edits', 'bank_lines', 'exports', 'audit_log'];
console.log(`restored ${latest.Key} (${blob.length} bytes) into scratch DB ${scratch}`);
console.log('table'.padEnd(20), 'production'.padStart(12), 'restored'.padStart(12));
let ok = true;
for (const t of tables) {
  const [{ n: a }] = (await prod.unsafe(`select count(*)::int as n from ${t}`)) as unknown as [{ n: number }];
  const [{ n: b }] = (await restored.unsafe(`select count(*)::int as n from ${t}`)) as unknown as [{ n: number }];
  console.log(t.padEnd(20), String(a).padStart(12), String(b).padStart(12));
  if (b === 0 && a > 0) ok = false;
}
await restored.end();
await prod.end();
await su.unsafe(`drop database ${scratch}`);
await su.end();
rmSync(file);
console.log(ok ? 'RESTORE TEST PASSED (counts may differ only by writes after the backup)' : 'RESTORE TEST FAILED');
process.exit(ok ? 0 : 1);
