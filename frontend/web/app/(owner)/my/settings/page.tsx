import { ownerBusiness, requireOwner } from '@ledgerlens/modules/owner/server/owner';
import { ownerWhatsapp } from '@ledgerlens/modules/owner/server/whatsapp';
import { OwnerSettings } from '@ledgerlens/modules/owner/ui/settings';

export const metadata = { title: 'Settings' };
export const dynamic = 'force-dynamic';

export default async function Page() {
  const o = await requireOwner('/my/settings');
  const [business, whatsapp] = await Promise.all([ownerBusiness(o), ownerWhatsapp(o)]);
  return <OwnerSettings business={business} whatsapp={whatsapp} />;
}
