import { PageHeader } from '@ledgerlens/ui';
import { requireFirm } from '@/lib/context';
import { loadGroupMapping } from '@/lib/data/groups';
import { GroupMappingTable } from '@/components/wa/group-mapping';

export const metadata = { title: 'Map groups' };
export const dynamic = 'force-dynamic';

export default async function GroupsPage() {
  const c = await requireFirm('read', '/clients/groups');
  const data = await c.db((tx) => loadGroupMapping(tx, c.firmId));
  return (
    <>
      <PageHeader title="Map groups to clients" meta="Each WhatsApp group has its own ledger and Excel file. Group several under one client only when they belong together." />
      <GroupMappingTable data={data} canManage={c.can('manage_groups')} />
    </>
  );
}
