import { requireFirm } from '@ledgerlens/modules/shared/server/context';
import { loadLatestWaConnection } from '@ledgerlens/modules/settings/server/settings-pages';
import { ConnectPanel } from '@ledgerlens/modules/whatsapp/ui/connect-panel';

export const metadata = { title: 'WhatsApp' };
export const dynamic = 'force-dynamic';

export default async function Page() {
  const c = await requireFirm('read', '/settings/whatsapp');
  const w = await loadLatestWaConnection(c);
  return (
    <ConnectPanel
      initial={w}
      canManage={c.can('manage_whatsapp')}
    />
  );
}
