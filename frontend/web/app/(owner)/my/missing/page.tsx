import { requireOwner } from '@ledgerlens/modules/owner/server/owner';
import { OwnerMissingView } from '@ledgerlens/modules/owner/ui/missing';

export const metadata = { title: 'What is missing' };
export const dynamic = 'force-dynamic';

export default async function Page() {
  await requireOwner('/my/missing');
  return <OwnerMissingView />;
}
