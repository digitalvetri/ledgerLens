import { loadAdminAudit } from '@ledgerlens/modules/admin/server/admin-pages';
import { Card } from '@ledgerlens/ui';
import { istDateTime } from '@ledgerlens/modules/shared/ui/format';

export const metadata = { title: 'Admin audit log' };
export const dynamic = 'force-dynamic';

export default async function AdminAudit() {
  const rows = await loadAdminAudit(500);
  return (
    <>
      <h1 className="pb-1 text-2xl font-semibold">Audit log</h1>
      <p className="pb-5 text-[13px] text-text-3">Platform-level actions (users, firms, licences). Each firm also has its own log under Settings → Audit log.</p>
      <Card className="overflow-x-auto">
        <table className="w-full text-[13px]">
          <thead><tr className="border-b border-line bg-surface-2 text-left">{['When', 'Admin', 'Action', 'Details'].map((h) => <th key={h} className="micro px-3 py-2 font-medium">{h}</th>)}</tr></thead>
          <tbody className="divide-y divide-line">
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="num whitespace-nowrap px-3 py-2 text-text-2">{istDateTime(new Date(r.created_at).toISOString())}</td>
                <td className="whitespace-nowrap px-3 py-2">{r.actor_email ?? 'System'}</td>
                <td className="num whitespace-nowrap px-3 py-2">{r.action}</td>
                <td className="max-w-xl truncate px-3 py-2 text-text-3">{JSON.stringify(r.meta)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </>
  );
}
