import { requireOwner } from '@ledgerlens/modules/owner/server/owner';
import { OwnerSend } from '@ledgerlens/modules/owner/ui/send';

export const metadata = { title: 'Send' };
export const dynamic = 'force-dynamic';

export default async function Page() {
  await requireOwner('/my/send');
  return <OwnerSend />;
}
