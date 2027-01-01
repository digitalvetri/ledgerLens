/**
 * The database looks after itself (db-ops queue):
 *   backup        when an admin presses Run backup; with BACKUP_AUTO=weekly (live) also Sundays 02:00 IST — encrypted pg_dump to object storage, keeps BACKUP_RETENTION_DAYS (14; live 35)
 *   restore_test  Sundays 03:30 IST — restores the newest backup into a throwaway database and compares counts
 *   health_check  nightly 02:30 IST — data consistency checks (see health-check.ts)
 * Every run is recorded in ops_runs; platform admins get a plain-words email when something needs attention.
 */
import { backupConfig, redact, runBackup, runRestoreTest } from '@ledgerlens/db/backup';
import type { Db } from '@ledgerlens/db';
import { logger } from '@ledgerlens/server';
import { DB_CHECKS, humanBytes, type OpsKind } from '@ledgerlens/server/db-health';
import { runHealthChecks } from './health-check';
import { alertAdmins, finishRun, opsDb, startRun } from './runs';

export const DB_OPS_SCHEDULES: { id: string; kind: OpsKind; pattern: string }[] = [
  { id: 'db-health-nightly', kind: 'health_check', pattern: '0 21 * * *' }, // 02:30 IST
  { id: 'db-restore-test-weekly', kind: 'restore_test', pattern: '0 22 * * 6' }, // Sunday 03:30 IST
];

/** The automatic backup, only where BACKUP_AUTO=weekly. Before the weekly restore test, so that test checks the fresh file. */
export const WEEKLY_BACKUP = { id: 'db-backup-weekly', kind: 'backup' as const, pattern: '30 20 * * 6' }; // Sunday 02:00 IST

const adminUrl = () => {
  const u = process.env.DATABASE_ADMIN_URL;
  if (!u) throw new Error('DATABASE_ADMIN_URL is not set');
  return u;
};
const msg = (e: unknown) => redact(e instanceof Error ? e.message : String(e));

export async function backupJob(triggeredBy?: string, db: Db = opsDb()) {
  const run = await startRun('backup', triggeredBy, db);
  try {
    const r = await runBackup(adminUrl(), backupConfig());
    await finishRun(run.id, { status: 'ok', details: { key: r.key, bucket: r.bucket, bytes: r.bytes, dumpBytes: r.dumpBytes, durationMs: r.durationMs, pruned: r.pruned.length, kept: r.kept } }, db);
    logger.info({ key: r.key, bytes: r.bytes, ms: r.durationMs, pruned: r.pruned.length }, 'db backup done');
    return r;
  } catch (e) {
    await finishRun(run.id, { status: 'failed', error: msg(e) }, db);
    await alertAdmins('The database backup failed', 'The copy of the database could not be made. Your data is still safe in the live database, but there is no fresh copy.', [
      `What went wrong: ${msg(e)}`,
      'What to do: press "Run backup" on the System page. If it fails again, ask your technical contact to check object storage and the worker logs.',
    ], db);
    throw e;
  }
}

export async function restoreTestJob(triggeredBy?: string, db: Db = opsDb()) {
  const run = await startRun('restore_test', triggeredBy, db);
  try {
    const r = await runRestoreTest(adminUrl(), backupConfig());
    const details = { key: r.key, bytes: r.bytes, durationMs: r.durationMs, tables: r.tables };
    if (!r.ok) {
      const bad = r.tables.filter((t) => t.restored < 0 || (t.restored === 0 && t.production > 0)).map((t) => t.table);
      await finishRun(run.id, { status: 'failed', details, error: `Restored copy is missing data in: ${bad.join(', ')}` }, db);
      await alertAdmins('Weekly backup test failed', 'We tried to restore the newest backup into a scratch database and it came back incomplete. Backups may not be usable.', [
        `Tables that came back empty or missing: ${bad.join(', ')}`,
        'What to do: press "Run backup now", then ask your technical contact to run the restore test again (see the runbook).',
      ], db);
    } else await finishRun(run.id, { status: 'ok', details }, db);
    return r;
  } catch (e) {
    await finishRun(run.id, { status: 'failed', error: msg(e) }, db);
    await alertAdmins('Weekly backup test could not run', 'The weekly test that proves backups can be restored did not finish.', [
      `What went wrong: ${msg(e)}`,
      'What to do: check that a recent backup exists on the Database health page; if not, press "Run backup now".',
    ], db);
    throw e;
  }
}

export async function healthCheckJob(triggeredBy?: string, db: Db = opsDb(), opts: { firmId?: string; alert?: boolean } = {}) {
  const run = await startRun('health_check', triggeredBy, db);
  try {
    const t0 = Date.now();
    const checks = await runHealthChecks(db, { firmId: opts.firmId });
    const problems = checks.filter((c) => c.count > 0);
    const status = problems.length ? 'warning' : 'ok';
    const row = await finishRun(run.id, { status, details: { checks, durationMs: Date.now() - t0, ...(opts.firmId ? { firmId: opts.firmId } : {}) } }, db);
    if (problems.length && opts.alert !== false) {
      await alertAdmins(
        `Data check found ${problems.length} thing${problems.length === 1 ? '' : 's'} to look at`,
        'Nothing is lost. The nightly check found some records that do not line up. Each line says what and how to fix it:',
        problems.map((p) => `${p.label}: ${p.count}. ${DB_CHECKS[p.key].advice}`),
        db,
      );
    }
    return { run: row, checks };
  } catch (e) {
    await finishRun(run.id, { status: 'failed', error: msg(e) }, db);
    if (opts.alert !== false) await alertAdmins('Nightly data check could not run', 'The check that looks for records that do not line up did not finish.', [`What went wrong: ${msg(e)}`], db);
    throw e;
  }
}

export async function runDbOp(kind: OpsKind, triggeredBy?: string) {
  if (kind === 'backup') {
    const r = await backupJob(triggeredBy);
    return { key: r.key, size: humanBytes(r.bytes) };
  }
  if (kind === 'restore_test') {
    const r = await restoreTestJob(triggeredBy);
    return { key: r.key, ok: r.ok };
  }
  const r = await healthCheckJob(triggeredBy);
  return { status: r.run.status, problems: r.checks.filter((c) => c.count > 0).length };
}
