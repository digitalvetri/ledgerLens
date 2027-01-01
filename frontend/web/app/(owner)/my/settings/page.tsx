import { ownerBusiness, requireOwner } from '@ledgerlens/modules/owner/server/owner';
import { ownerKanakku } from '@ledgerlens/modules/owner/server/kanakku';
import { ownerWhatsapp } from '@ledgerlens/modules/owner/server/whatsapp';
import { OwnerSettings } from '@ledgerlens/modules/owner/ui/settings';

export const metadata = { title: 'Settings' };
export const dynamic = 'force-dynamic';

export default async function Page({ searchParams }: { searchParams: Promise<{ kanakku?: string }> }) {
  const o = await requireOwner('/my/settings');
  const [business, whatsapp, kanakku] = await Promise.all([ownerBusiness(o), ownerWhatsapp(o), ownerKanakku(o)]);
  return <OwnerSettings business={business} whatsapp={whatsapp} kanakku={kanakku} kanakkuResult={(await searchParams).kanakku} />;
}
