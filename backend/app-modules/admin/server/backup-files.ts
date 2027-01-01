import 'server-only';
import { backupConfig, listBackups, weeklyBackup } from '@ledgerlens/db/backup';

/** The saved backup files, newest first; files is null when the file storage does not answer. */
export async function loadBackupFiles() {
  const cfg = backupConfig();
  const files = await listBackups(cfg).then((all) => all.map((b) => ({ name: b.key.slice(cfg.prefix.length), at: b.lastModified.toISOString(), size: b.size })), () => null);
  return { files, keepDays: cfg.retentionDays, weekly: weeklyBackup() };
}

/** One saved backup by its file name. Only a file that is in the backup list, never a path made up by the caller. */
export async function findBackup(name: string) {
  const cfg = backupConfig();
  return /^[\w-]+\.dump\.enc$/.test(name) ? (await listBackups(cfg)).find((b) => b.key === cfg.prefix + name) : undefined;
}
