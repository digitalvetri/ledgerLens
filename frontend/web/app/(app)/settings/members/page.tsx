import { requireFirm } from '@ledgerlens/modules/shared/server/context';
import { loadMembers } from '@ledgerlens/modules/settings/server/settings-pages';
import { MembersView } from '@ledgerlens/modules/settings/ui/members-view';

export const metadata = { title: 'Members & roles' };
export const dynamic = 'force-dynamic';

export default async function Page() {
  const c = await requireFirm('read', '/settings/members');
  const rows = await loadMembers(c);
  return <MembersView rows={rows} canManage={c.can('manage_members')} isOwner={c.role === 'owner'} />;
}
