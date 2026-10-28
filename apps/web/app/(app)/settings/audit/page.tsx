import { and, auditLog, desc, eq, ilike, user } from '@ledgerlens/db';
import { Card, EmptyState } from '@ledgerlens/ui';
import { requireFirm } from '@/lib/context';
import { istDateTime } from '@/components/txn/format';

export const metadata = { title: 'Audit log' };
export const dynamic = 'force-dynamic';

export default async function Page({ searchParams }: { searchParams: Promise<{ action?: string }> }) {
  const sp = await searchParams;
  const c = await requireFirm('manage_settings', '/settings/audit');
  const rows = await c.db((tx) =>
    tx
      .select({ id: auditLog.id, action: auditLog.action, entity: auditLog.entity, entityId: auditLog.entityId, meta: auditLog.meta, ip: auditLog.ip, at: auditLog.createdAt, by: user.name })
      .from(auditLog)
      .leftJoin(user, eq(user.id, auditLog.actorUserId))
      .where(and(eq(auditLog.firmId, c.firmId), sp.action ? ilike(auditLog.action, `${sp.action}%`) : undefined))
      .orderBy(desc(auditLog.createdAt))
      .limit(300),
  );
  return (
    <Card className="overflow-x-auto">
      <form className="flex gap-2 border-b border-line p-3">
        <input name="action" defaultValue={sp.action} placeholder="Filter by action (e.g. transaction, recon, export)" aria-label="Filter by action" className="h-9 flex-1 rounded-[var(--radius-sm)] border border-line-strong bg-surface px-3 text-sm" />
      </form>
      {rows.length ? (
        <table className="w-full text-[13px]">
          <thead>
            <tr className="border-b border-line bg-surface-2 text-left">
              <th className="micro px-3 py-2 font-medium">When</th>
              <th className="micro px-3 py-2 font-medium">Who</th>
              <th className="micro px-3 py-2 font-medium">Action</th>
              <th className="micro px-3 py-2 font-medium">Details</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="num whitespace-nowrap px-3 py-2 text-text-2">{istDateTime(r.at.toISOString())}</td>
                <td className="whitespace-nowrap px-3 py-2">{r.by ?? 'System'}</td>
                <td className="num whitespace-nowrap px-3 py-2">{r.action}</td>
                <td className="max-w-md truncate px-3 py-2 text-text-3">{r.entity}{r.entityId ? ` ${r.entityId.slice(0, 8)}` : ''} {JSON.stringify(r.meta) !== '{}' ? JSON.stringify(r.meta) : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <EmptyState title="No events" body="Logins, approvals, edits, exports and settings changes appear here." />
      )}
    </Card>
  );
}
