import { requireOwner } from '@ledgerlens/modules/owner/server/owner';
import { OwnerVouchers } from '@ledgerlens/modules/owner/ui/vouchers';

export const metadata = { title: 'Vouchers' };
export const dynamic = 'force-dynamic';

export default async function Page() {
  await requireOwner('/my/vouchers');
  return <OwnerVouchers />;
}
