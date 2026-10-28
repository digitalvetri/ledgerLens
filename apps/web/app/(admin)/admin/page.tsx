import Link from 'next/link';
import { asc, appDb, featureFlags, system } from '@ledgerlens/db';
import { periodOf } from '@ledgerlens/core/dates';
import { queue, QUEUES } from '@ledgerlens/server';
import { brand } from '@ledgerlens/config/brand';
import { Badge, Card, CardHeader } from '@ledgerlens/ui';
import { requireSuperAdmin } from '@/lib/admin';
import { AdminControls } from './controls';

export const metadata = { title: 'Platform console', robots: { index: false } };
export const dynamic = 'force-dynamic';


export default async function AdminPage() {
  const s = await requireSuperAdmin();
  const period = periodOf(new Date(), 'Asia/Kolkata');
  const [firms, flags, queues, evo] = await Promise.all([
    system.adminFirmOverview(period),
    appDb().select().from(featureFlags).orderBy(asc(featureFlags.key)),
    Promise.all(Object.values(QUEUES).map(async (q) => ({ name: q, ...((await queue(q).getJobCounts('waiting', 'active', 'delayed', 'failed', 'completed')) as Record<'waiting' | 'active' | 'delayed' | 'failed' | 'completed', number>) }))),
    fetch(process.env.EVOLUTION_BASE_URL!).then((r) => r.json() as Promise<{ version?: string }>).catch(() => null),
  ]);
  type F = { firm_id: string; name: string; slug: string; status: string; has_ai_key: boolean; captures_processed: number; ai_calls_haiku: number; ai_calls_sonnet: number; ai_cost_micro_usd: number; wa_connected: number; wa_total: number; members: number };
  const rows = firms as unknown as F[];
  return (
    <main id="main" className="mx-auto max-w-[1400px] px-4 py-8 sm:px-6">
      <div className="mb-6 flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">{brand.name} platform console</h1>
        <Badge tone="info">Super-admin · {s.user.email}</Badge>
        <Link className="ml-auto text-sm underline" href="/admin/queues">Open Bull Board ↗</Link>
      </div>
      <Card className="mb-6 overflow-x-auto">
        <CardHeader title={`Firms (${rows.length}) · ${period}`} />
        <table className="w-full text-[13px]">
          <thead>
            <tr className="border-b border-line bg-surface-2 text-left">
              {['Firm', 'Licence', 'AI key', 'Read this month', 'WA', 'AI calls (H/S)', 'AI cost (firm’s account)', 'Members', ''].map((h) => <th key={h} className="micro px-3 py-2 font-medium">{h}</th>)}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((f) => (
              <tr key={f.firm_id}>
                <td className="px-3 py-2"><div className="font-medium">{f.name}</div><div className="num text-text-3">{f.slug}</div></td>
                <td className="px-3 py-2"><Badge tone={f.status === 'active' ? 'ok' : 'bad'}>{f.status}</Badge></td>
                <td className="px-3 py-2">{f.has_ai_key ? <Badge tone="ok">saved</Badge> : <Badge tone="warn">missing</Badge>}</td>
                <td className="num px-3 py-2">{f.captures_processed}</td>
                <td className="num px-3 py-2">{f.wa_connected}/{f.wa_total}</td>
                <td className="num px-3 py-2">{f.ai_calls_haiku}/{f.ai_calls_sonnet}</td>
                <td className="num px-3 py-2">${(Number(f.ai_cost_micro_usd) / 1e6).toFixed(2)}</td>
                <td className="num px-3 py-2">{f.members}</td>
                <td className="flex gap-3 px-3 py-2">
                  <form action="/api/admin/impersonate" method="post">
                    <input type="hidden" name="firmId" value={f.firm_id} />
                    <button className="underline">View as (read-only)</button>
                  </form>
                  <form action="/api/admin/firm-status" method="post">
                    <input type="hidden" name="firmId" value={f.firm_id} />
                    <input type="hidden" name="status" value={f.status === 'suspended' ? 'active' : 'suspended'} />
                    <button className="underline">{f.status === 'suspended' ? 'Reactivate' : 'Suspend'}</button>
                  </form>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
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
    </main>
  );
}
