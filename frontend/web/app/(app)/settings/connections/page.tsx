import { notFound } from 'next/navigation';
import { requireFirm } from '@ledgerlens/modules/shared/server/context';
import { loadConnections } from '@ledgerlens/modules/settings/server/connections';
import { ConnectionsView } from '@ledgerlens/modules/settings/ui/connections';

export const metadata = { title: 'Connections' };
export const dynamic = 'force-dynamic';

export default async function Page() {
  const c = await requireFirm('read', '/settings/connections');
  if (c.firm.kind === 'user') notFound(); // Company login only
  return <ConnectionsView {...await loadConnections(c)} canManage={c.can('manage_settings')} canFetch={c.can('review')} />;
}
