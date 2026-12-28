import { requireOwner } from '@ledgerlens/modules/owner/server/owner';
import { OwnerOrders } from '@ledgerlens/modules/owner/ui/orders';

export const metadata = { title: 'Orders' };
export const dynamic = 'force-dynamic';

export default async function Page() {
  await requireOwner('/my/orders');
  return <OwnerOrders />;
}
