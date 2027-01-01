import { kanakkuGate } from '@ledgerlens/modules/owner/server/kanakku';
import { requireOwner } from '@ledgerlens/modules/owner/server/owner';
import { ownerAlerts } from '@ledgerlens/modules/owner/server/alerts';
import { questionCount } from '@ledgerlens/modules/owner/server/questions';
import { OwnerShell } from '@ledgerlens/modules/owner/ui/shell';

export const dynamic = 'force-dynamic';

/** The User login's own screens. Firm logins are sent back to their dashboard. */
export default async function OwnerLayout({ children }: { children: React.ReactNode }) {
  const o = await requireOwner('/my', false);
  if (await kanakkuGate(o)) return children; // only the Connect screen opens, without the menu
  const questions = await questionCount(o);
  return (
    <OwnerShell name={o.clientName} questions={questions} alerts={await ownerAlerts(o, questions)} user={{ name: o.user.name ?? '', email: o.user.email, theme: o.user.theme ?? 'system' }}>
      {children}
    </OwnerShell>
  );
}
