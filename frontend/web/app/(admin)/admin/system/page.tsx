import Link from 'next/link';
import { Card, CardHeader } from '@ledgerlens/ui';
import { loadAdminSystem } from '@ledgerlens/modules/admin/server/admin-pages';
import { AdminControls } from '@ledgerlens/modules/admin/ui/controls';
import { DatabaseHealthSection } from '@ledgerlens/modules/admin/ui/db-health';

export const metadata = { title: 'Admin · System', robots: { index: false } };
export const dynamic = 'force-dynamic';

export default async function AdminSystemPage() {
  const { flags, queues, evolutionVersion, health } = await loadAdminSystem();
  return (
    <>
      <div className="mb-5 flex items-center gap-3"><h1 className="text-2xl font-semibold">System</h1><Link className="ml-auto text-sm underline" href="/admin/queues">Open Bull Board ↗</Link></div>
      <DatabaseHealthSection data={health} />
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
          <p className="px-3 py-2 text-[12px] text-text-3">Evolution API: {evolutionVersion ? `v${evolutionVersion} reachable` : 'unreachable'}</p>
        </Card>
        <AdminControls flags={flags} />
      </div>
    </>
  );
}
