/**
 * Download + decrypt one backup to a plain pg_dump file, ready for pg_restore (see backend/docs/runbooks/database.md).
 *   pnpm --filter @ledgerlens/db fetch-backup                 → lists backups, newest first
 *   pnpm --filter @ledgerlens/db fetch-backup latest out.dump → newest backup
 *   pnpm --filter @ledgerlens/db fetch-backup db/2026-12-01T20-30-00-000Z.dump.enc out.dump
 */
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { backupConfig, decryptBackup, downloadBackup, listBackups } from '../src/backup';

const [which, out] = process.argv.slice(2);
const cfg = backupConfig();
const all = await listBackups(cfg);
if (!which) {
  console.log(`Backups in ${cfg.bucket}/${cfg.prefix} (newest first):`);
  for (const b of all) console.log(`  ${b.key}  ${(b.size / 1048576).toFixed(1)} MB  ${b.lastModified.toISOString()}`);
  if (!all.length) console.log('  (none)');
  process.exit(0);
}
const key = which === 'latest' ? all[0]?.key : which;
if (!key) throw new Error('No backups found');
const file = resolve(process.env.INIT_CWD ?? process.cwd(), out ?? `ledgerlens-restore.dump`);
writeFileSync(file, decryptBackup(await downloadBackup(key, cfg)), { mode: 0o600 });
console.log(`Decrypted ${key} → ${file}`);
