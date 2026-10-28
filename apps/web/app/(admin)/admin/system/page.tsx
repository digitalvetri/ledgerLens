import Link from 'next/link';
import { asc, appDb, featureFlags } from '@ledgerlens/db';
import { queue, QUEUES } from '@ledgerlens/server';
import { Card, CardHeader } from '@ledgerlens/ui';
import { AdminControls } from './controls';

export const metadata = { title: 'Admin · System', robots: { index: false } };
export const dynamic = 'force-dynamic';


export default async function AdminSystemPage() {
  const [flags, queues, evo] = await Promise.all([
    appDb().select().from(featureFlags).orderBy(asc(featureFlags.key)),
    Promise.all(Object.values(QUEUES).map(async (q) => ({ name: q, ...((await queue(q).getJobCounts('waiting', 'active', 'delayed', 'failed', 'completed')) as Record<'waiting' | 'active' | 'delayed' | 'failed' | 'completed', number>) }))),
    fetch(process.env.EVOLUTION_BASE_URL!).then((r) => r.json() as Promise<{ version?: string }>).catch(() => null),
  ]);
  return (
    <>
      <div className="mb-5 flex items-center gap-3"><h1 className="text-2xl font-semibold">System</h1><Link className="ml-auto text-sm underline" href="/admin/queues">Open Bull Board ↗</Link></div>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="overflow-x-auto">
          <CardHeader title="Queues" />
          <table className="w-full text-[13px]">
            <thead><tr className="border-b border-line bg-surface-2 text-left">{['Queue', 'Waiting', 'Active', 'Delayed', 'Failed', 'Done'].map((h) => <th key={h} className="micro px-3 py-2 font-medium">{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-line">
              {queues.map((q) => (
                <tr key={q.name}>
                  <td className="num px-3 py-2">{q.name}</td>
                  <td className="num px-3 py-2">{q.waiting}</td>
                  <td className="num px-3 py-2">{q.active}</td>
                  <td className="num px-3 py-2">{q.delayed}</td>
                  <td className={`num px-3 py-2 ${q.failed ? 'text-bad' : ''}`}>{q.failed}</td>
                  <td className="num px-3 py-2 text-text-3">{q.completed}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="px-3 py-2 text-[12px] text-text-3">Evolution API: {evo?.version ? `v${evo.version} reachable` : 'unreachable'}</p>
        </Card>
        <AdminControls
          flags={flags.map((f) => ({ key: f.key, enabled: f.enabled, description: f.description }))}
        />
      </div>
    </>
  );
}
