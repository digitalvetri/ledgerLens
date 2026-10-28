import { desc, eq, waConnections } from '@ledgerlens/db';
import { requireFirm } from '@/lib/context';
import { ConnectPanel } from '@/components/wa/connect-panel';

export const metadata = { title: 'WhatsApp' };
export const dynamic = 'force-dynamic';

export default async function Page() {
  const c = await requireFirm('read', '/settings/whatsapp');
  const [w] = await c.db((tx) => tx.select().from(waConnections).where(eq(waConnections.firmId, c.firmId)).orderBy(desc(waConnections.createdAt)).limit(1));
  return (
    <ConnectPanel
      initial={w ? { id: w.id, status: w.status, phoneNumber: w.phoneNumber, lastSeenAt: w.lastSeenAt?.toISOString() ?? null, qr: w.lastQr } : null}
      canManage={c.can('manage_whatsapp')}
    />
  );
}
