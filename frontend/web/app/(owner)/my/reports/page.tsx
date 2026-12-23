import { requireOwner } from '@ledgerlens/modules/owner/server/owner';
import { OwnerReports } from '@ledgerlens/modules/owner/ui/reports';

export const metadata = { title: 'Reports' };
export const dynamic = 'force-dynamic';

export default async function Page() {
  await requireOwner('/my/reports');
  return <OwnerReports />;
}
