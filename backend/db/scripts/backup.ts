/**
 * Encrypted backup (§15): pg_dump (custom format) → AES-256-GCM → `${BACKUP_BUCKET}/${BACKUP_PREFIX}<ts>.dump.enc`
 * (default `${S3_BUCKET}-backups/db/`), then deletes copies older than BACKUP_RETENTION_DAYS (default 14; the newest
 * copy is always kept). Key: BACKUP_ENCRYPTION_KEY (32-byte base64), falls back to ENCRYPTION_KEY.
 * The worker runs the same code nightly (db-ops queue); this CLI is for a manual run:
 *   pnpm --filter @ledgerlens/db backup
 */
import { backupConfig, runBackup } from '../src/backup';

if (import.meta.url === `file://${process.argv[1]}`) {
  const cfg = backupConfig();
  const r = await runBackup(process.env.DATABASE_ADMIN_URL!, cfg);
  console.log(
    `backup ${r.bucket}/${r.key}: ${r.dumpBytes} bytes dump → ${r.bytes} bytes encrypted in ${r.durationMs} ms; ` +
      `deleted ${r.pruned.length} older than ${cfg.retentionDays} days; ${r.kept} kept`,
  );
}
