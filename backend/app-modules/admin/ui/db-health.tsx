import { Card, CardHeader, Dot, type Tone } from '@ledgerlens/ui';
import {
  backupLight,
  DB_CHECKS,
  healthLight,
  humanBytes,
  queueLight,
  restoreLight,
  type DatabaseHealth,
  type DbCheckResult,
  type Light,
  type OpsRun,
} from '@ledgerlens/server/db-health';
import { DbHealthActions } from './db-health-actions';

const TONE: Record<Light, Tone> = { green: 'ok', amber: 'warn', red: 'bad', grey: 'neutral' };
const WORD: Record<Light, string> = { green: 'All good', amber: 'Needs a look', red: 'Problem', grey: 'Not available' };

const when = (d: Date | string | null | undefined) =>
  d ? new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '—';

function ago(d: Date | string | null | undefined, now: Date) {
  if (!d) return '';
  const m = Math.round((now.getTime() - new Date(d).getTime()) / 60_000);
  if (m < 2) return 'just now';
  if (m < 90) return `${m} minutes ago`;
  const h = Math.round(m / 60);
  if (h < 36) return `${h} hours ago`;
  return `${Math.round(h / 24)} days ago`;
}

function Row({ light, title, children }: { light: Light; title: React.ReactNode; children?: React.ReactNode }) {
  return (
    <li className="flex items-start gap-3 px-4 py-3">
      <span className="mt-1.5"><Dot tone={TONE[light]} label={WORD[light]} /></span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
          <p className="text-sm font-medium text-text">{title}</p>
          <span className={`text-[12px] ${light === 'red' ? 'text-bad' : light === 'amber' ? 'text-warn' : 'text-text-3'}`}>{WORD[light]}</span>
        </div>
        {children ? <div className="mt-0.5 text-[13px] leading-relaxed text-text-2">{children}</div> : null}
      </div>
    </li>
  );
}

const runDetails = (r: OpsRun | null) => (r?.details ?? {}) as Record<string, unknown>;

function runSentence(r: OpsRun | null, now: Date, what: string) {
  if (!r) return `No ${what} has run yet. The first one runs tonight, or press the button below.`;
  const at = `${when(r.startedAt)} (${ago(r.startedAt, now)})`;
  if (r.status === 'running') return `Running since ${at}…`;
  if (r.status === 'failed') return `Failed on ${at}. ${r.error ? `Reason: ${r.error}` : ''}`;
  return `${r.status === 'ok' ? 'Worked' : 'Finished'} on ${at}.`;
}

export function DatabaseHealthSection({ data }: { data: DatabaseHealth }) {
  const now = new Date(data.checkedAt);
  const backup = data.runs.backup;
  const restore = data.runs.restore_test;
  const health = data.runs.health_check;
  const checks = (runDetails(health).checks as DbCheckResult[] | undefined) ?? [];
  const problems = checks.filter((c) => c.count > 0);
  const restoreTables = (runDetails(restore).tables as { table: string; production: number; restored: number }[] | undefined) ?? [];
  const dbLight: Light = !data.up.ok ? 'red' : (data.up.ms ?? 0) > 1000 ? 'amber' : 'green';
  const migLight: Light = !data.migrations ? 'grey' : data.migrations.applied >= data.migrations.expected ? 'green' : 'amber';
  const slowLight: Light = data.slow.mode === 'unavailable' ? 'grey' : data.slow.items.length ? 'amber' : 'green';
  const failedJobs = (data.queues ?? []).filter((q) => q.failed > 0 || q.waiting > 0);
  const jobsLight: Light = !data.queues ? 'red' : data.queues.reduce<Light>((worst, q) => {
    const l = queueLight(q);
    return l === 'red' || worst === 'red' ? 'red' : l === 'amber' || worst === 'amber' ? 'amber' : 'green';
  }, 'green');

  return (
    <Card className="mb-6">
      <CardHeader title="Database health" action={<span className="text-[12px] text-text-3">Checked {when(data.checkedAt)}</span>} />
      <ul className="divide-y divide-line">
        <Row light={dbLight} title={data.up.ok ? 'Database is running' : 'Database is not answering'}>
          {data.up.ok ? `Answered in ${data.up.ms} ms.` : `The app cannot reach the database right now (${data.up.error ?? 'no answer'}). Nobody can work until it is back — see the runbook.`}
        </Row>
        {data.up.ok ? (
          <Row light="green" title={`Database size: ${humanBytes(data.sizeBytes)}`}>
            Everything stored: books, statements, users and history. Pictures and PDFs are kept separately in file storage.
          </Row>
        ) : null}

        <Row light={backupLight(backup, now)} title="Nightly backup">
          {runSentence(backup, now, 'backup')}
          {backup?.status === 'ok' ? ` Size ${humanBytes(Number(runDetails(backup).bytes))}, copies kept: ${String(runDetails(backup).kept ?? '—')}.` : null}
          {backup?.status !== 'ok' && data.lastGoodBackup ? ` Last good backup: ${when(data.lastGoodBackup.startedAt)}.` : null}
        </Row>

        <Row light={restoreLight(restore, now)} title="Weekly backup test (restore into a spare database)">
          {runSentence(restore, now, 'backup test')}
          {restore?.status === 'ok' && restoreTables.length ? ` All ${restoreTables.length} main tables came back.` : null}
        </Row>

        <Row
          light={healthLight(health, now)}
          title={health?.status === 'warning' ? `Nightly data check found ${problems.length} thing${problems.length === 1 ? '' : 's'} to look at` : 'Nightly data check'}
        >
          {runSentence(health, now, 'data check')}
          {checks.length ? (
            <ul className="mt-2 grid gap-1.5">
              {checks.map((c) => (
                <li key={c.key} className="flex items-start gap-2">
                  <span className="mt-1.5"><Dot tone={c.count ? 'warn' : 'ok'} label={c.count ? 'Needs a look' : 'All good'} /></span>
                  <span className="min-w-0 flex-1">
                    {c.label}: <span className="num font-medium text-text">{c.count}</span>
                    {c.count ? <span className="block text-[12px] text-text-3">{DB_CHECKS[c.key]?.advice}</span> : null}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
        </Row>

        <Row light={migLight} title="Database updates (migrations)">
          {data.migrations
            ? `${data.migrations.applied} of ${data.migrations.expected} applied${data.migrations.latestName ? `, newest: ${data.migrations.latestName}` : ''}${data.migrations.latestAt ? ` (${when(data.migrations.latestAt)})` : ''}.${data.migrations.applied < data.migrations.expected ? ' Run `pnpm db:migrate` (or redeploy) to apply the rest.' : ''}`
            : 'Could not read the list of applied updates.'}
        </Row>

        <Row light={slowLight} title="Slow database work">
          {data.slow.mode === 'unavailable'
            ? 'Not enabled on this server.'
            : data.slow.items.length
              ? (
                <ul className="mt-1 grid gap-1">
                  {data.slow.items.map((q, i) => (
                    <li key={i} className="break-all font-mono text-[12px]">
                      {q.seconds.toFixed(1)} s{q.calls ? ` avg × ${q.calls}` : ''} — {q.query}
                    </li>
                  ))}
                </ul>
              )
              : data.slow.mode === 'pg_stat_statements'
                ? 'No query takes longer than half a second on average.'
                : 'Nothing has been running longer than 5 seconds. (Detailed slow-query history is not enabled.)'}
        </Row>

        <Row light={jobsLight} title="Background jobs">
          {!data.queues
            ? 'The job queue (Redis) is not answering — new WhatsApp items will wait until it is back.'
            : failedJobs.length
              ? (
                <ul className="mt-1 grid gap-1">
                  {failedJobs.map((q) => (
                    <li key={q.name} className="flex items-center gap-2">
                      <Dot tone={TONE[queueLight(q)]} />
                      <span className="num">{q.name}</span>: {q.waiting} waiting, {q.failed} failed
                    </li>
                  ))}
                </ul>
              )
              : 'Nothing waiting and nothing failed.'}
        </Row>
      </ul>

      {data.tables.length ? (
        <div className="border-t border-line px-4 py-3">
          <p className="micro mb-2 text-text-3">How much is stored</p>
          <dl className="grid grid-cols-1 gap-x-6 gap-y-1 text-[13px] sm:grid-cols-2">
            {data.tables.map((t) => (
              <div key={t.table} className="flex justify-between gap-3">
                <dt className="text-text-2">{t.label}</dt>
                <dd className="num text-text">{t.estimated ? '≈ ' : ''}{t.rows.toLocaleString('en-IN')}</dd>
              </div>
            ))}
          </dl>
        </div>
      ) : null}

      <DbHealthActions />
    </Card>
  );
}
