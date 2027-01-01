'use client';
import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Button, Card, Dot, type Tone } from '@ledgerlens/ui';
import { api } from '../../shared/ui/fetch';

export type JobLine = {
  kind: 'backup' | 'health_check'; title: string; button: string; result: string; tone: Tone; startedAt: string | null; running: boolean;
  found: { label: string; count: number; advice: string }[];
};
const GIVE_UP_MS = 5 * 60_000;

export function SystemJobs({ jobs }: { jobs: JobLine[] }) {
  return <Card><ul className="divide-y divide-line">{jobs.map((j) => <Job key={j.kind} job={j} />)}</ul></Card>;
}

function Job({ job }: { job: JobLine }) {
  const router = useRouter();
  /** The run that was the newest when the button was pressed: the new one is done when another, finished run shows up. */
  const [pressed, setPressed] = React.useState<{ before: string | null; at: number } | null>(null);
  const [error, setError] = React.useState('');
  const done = pressed !== null && job.startedAt !== pressed.before && !job.running;
  const busy = pressed !== null && !done;

  React.useEffect(() => {
    if (!busy || !pressed) return;
    const t = setInterval(() => {
      if (Date.now() - pressed.at < GIVE_UP_MS) return router.refresh();
      setPressed(null);
      setError('This is taking longer than usual. Open this page again in a few minutes.');
    }, 2500);
    return () => clearInterval(t);
  }, [busy, pressed, router]);

  async function run() {
    setError('');
    setPressed({ before: job.startedAt, at: Date.now() });
    try {
      await api('/api/admin/db-ops', { json: { kind: job.kind } });
    } catch (e) {
      setPressed(null);
      setError(`Could not start: ${(e as Error).message}`);
    }
  }

  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-3 px-5 py-5">
      <div className="min-w-0 flex-1 basis-64">
        <h2 className="text-[16px] font-semibold">{job.title}</h2>
        <p role="status" className="mt-1 flex items-center gap-2 text-[14px] text-text-2">
          <Dot tone={busy ? 'neutral' : job.tone} />
          <span className="min-w-0 break-words">{busy ? (job.kind === 'backup' ? 'Saving the backup now…' : 'Checking now…') : job.result}</span>
        </p>
        {error ? <p role="alert" className="mt-1 text-[13px] text-bad">{error}</p> : null}
        {!busy && job.found.length ? (
          <details className="mt-2 text-[13px]">
            <summary className="w-fit cursor-pointer font-medium text-gold-ink">Show</summary>
            <ul className="mt-2 grid gap-2">
              {job.found.map((f) => <li key={f.label}>{f.label}: <span className="num font-medium">{f.count}</span><span className="block text-text-3">{f.advice}</span></li>)}
            </ul>
          </details>
        ) : null}
      </div>
      <Button variant="secondary" loading={busy} onClick={run}>{job.button}</Button>
    </li>
  );
}
