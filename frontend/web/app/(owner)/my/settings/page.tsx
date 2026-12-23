import { ownerBusiness, requireOwner } from '@ledgerlens/modules/owner/server/owner';
import { OwnerSettings } from '@ledgerlens/modules/owner/ui/settings';

export const metadata = { title: 'Settings' };
export const dynamic = 'force-dynamic';

export default async function Page() {
  const o = await requireOwner('/my/settings');
  return <OwnerSettings business={await ownerBusiness(o)} />;
}
