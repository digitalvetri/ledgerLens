import { requireSuperAdmin } from '@ledgerlens/modules/admin/server/admin';
import { loadAdminAudit } from '@ledgerlens/modules/admin/server/admin-pages';
import { Card } from '@ledgerlens/ui';
import { istDateTime } from '@ledgerlens/modules/shared/ui/format';

export const metadata = { title: 'Admin audit log' };
export const dynamic = 'force-dynamic';

export default async function AdminAudit() {
  await requireSuperAdmin();
  const rows = await loadAdminAudit(500);
  return (
    <>
      <h1 className="pb-1 text-2xl font-semibold">Audit log</h1>
      <p className="pb-5 text-[13px] text-text-3">What admins did, newest first.</p>
      <Card className="overflow-x-auto">
        <table className="w-full text-[13px]">
          <thead><tr className="border-b border-line bg-surface-2 text-left">{['When', 'Who did it', 'What happened', 'Details'].map((h) => <th key={h} className="micro px-3 py-2 font-medium">{h}</th>)}</tr></thead>
          <tbody className="divide-y divide-line">
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="num whitespace-nowrap px-3 py-2 text-text-2">{istDateTime(r.at)}</td>
                <td className="whitespace-nowrap px-3 py-2">{r.by}</td>
                <td className="whitespace-nowrap px-3 py-2 font-medium">{r.what}</td>
                <td className="min-w-64 break-words px-3 py-2 text-text-2">{r.details}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </>
  );
}
