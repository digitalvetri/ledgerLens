import { requireOwner } from '@ledgerlens/modules/owner/server/owner';
import { listQuestions } from '@ledgerlens/modules/owner/server/questions';
import { OwnerQuestions } from '@ledgerlens/modules/owner/ui/questions';

export const metadata = { title: 'Questions' };
export const dynamic = 'force-dynamic';

export default async function Page() {
  const o = await requireOwner('/my/questions');
  return <OwnerQuestions items={await listQuestions(o)} />;
}
