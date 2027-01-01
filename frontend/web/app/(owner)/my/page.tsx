import { requireOwner } from '@ledgerlens/modules/owner/server/owner';
import { questionCount } from '@ledgerlens/modules/owner/server/questions';
import { kanakkuLost } from '@ledgerlens/modules/owner/server/kanakku';
import { sharedUserKey } from '@ledgerlens/server';
import { OwnerHome } from '@ledgerlens/modules/owner/ui/home';

export const metadata = { title: 'Home' };
export const dynamic = 'force-dynamic';

export default async function Page() {
  const o = await requireOwner();
  return <OwnerHome firstName={(o.user.name || 'there').split(' ')[0]!} questions={await questionCount(o)} kanakkuLost={await kanakkuLost(o)} paused={!o.firm.anthropicKeyEnc && !(await sharedUserKey())} />;
}
