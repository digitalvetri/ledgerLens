import { redirect } from 'next/navigation';
import { kanakkuGate, ownerKanakku } from '@ledgerlens/modules/owner/server/kanakku';
import { requireOwner } from '@ledgerlens/modules/owner/server/owner';
import { OwnerStart } from '@ledgerlens/modules/owner/ui/start';

export const metadata = { title: 'Start' };
export const dynamic = 'force-dynamic';

/** While Kanakku is not connected, a User login sees only this; once it is, this page only leads Home. */
export default async function Page({ searchParams }: { searchParams: Promise<{ kanakku?: string }> }) {
  const o = await requireOwner('/my/start', false);
  const [gate, kanakku] = [await kanakkuGate(o), await ownerKanakku(o)];
  if (!gate || !kanakku) redirect('/my');
  return <OwnerStart initial={kanakku} result={(await searchParams).kanakku} />;
}
