import { backupLight, DB_CHECKS, healthLight, humanBytes, type DatabaseHealth, type DbCheckResult, type Light, type OpsRun } from '@ledgerlens/server/db-health';
import { SystemJobs, type JobLine } from './system-jobs';

const TONE: Record<Light, JobLine['tone']> = { green: 'ok', amber: 'warn', red: 'bad', grey: 'neutral' };
const when = (d: Date | string) => new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const details = (r: OpsRun | null) => (r?.details ?? {}) as Record<string, unknown>;
const startedAt = (r: OpsRun | null) => (r ? new Date(r.startedAt).toISOString() : null);

/** The System page: the health check and the backup, each with its last result and a button to run it now. */
export function DatabaseHealthSection({ data }: { data: DatabaseHealth }) {
  const now = new Date(data.checkedAt);
  const { backup, health_check: health } = data.runs;
  const found = ((details(health).checks as DbCheckResult[] | undefined) ?? []).filter((c) => c.count > 0);
  const check: JobLine = {
    kind: 'health_check', title: 'Health check', button: 'Run health check', startedAt: startedAt(health), running: health?.status === 'running', tone: TONE[healthLight(health, now)],
    result: !health ? 'Not run yet.' : health.status === 'running' ? 'Checking now…' : health.status === 'failed' ? `The check did not finish on ${when(health.startedAt)}. ${health.error ?? ''}`
      : `${found.length ? `${found.length} ${found.length === 1 ? 'thing' : 'things'} to look at` : 'All good'} · checked ${when(health.startedAt)}`,
    found: health?.status === 'running' ? [] : found.map((c) => ({ label: c.label, count: c.count, advice: DB_CHECKS[c.key]?.advice ?? '' })),
  };
  const save: JobLine = {
    kind: 'backup', title: 'Backup', button: 'Run backup', startedAt: startedAt(backup), running: backup?.status === 'running', tone: TONE[backupLight(backup, now)], found: [],
    result: !backup ? 'No backup yet.' : backup.status === 'running' ? 'Saving the backup now…'
      : backup.status === 'failed' ? `Not saved on ${when(backup.startedAt)}. ${backup.error ?? ''}${data.lastGoodBackup ? ` Last saved backup: ${when(data.lastGoodBackup.startedAt)}.` : ''}`
      : `Saved ${when(backup.startedAt)} · ${humanBytes(Number(details(backup).bytes))} · ${String(details(backup).kept ?? '—')} ${details(backup).kept === 1 ? 'copy' : 'copies'} kept`,
  };
  return <SystemJobs jobs={[check, save]} />;
}
