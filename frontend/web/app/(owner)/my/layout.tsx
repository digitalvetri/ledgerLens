import { requireOwner } from '@ledgerlens/modules/owner/server/owner';
import { questionCount } from '@ledgerlens/modules/owner/server/questions';
import { OwnerShell } from '@ledgerlens/modules/owner/ui/shell';

export const dynamic = 'force-dynamic';

/** The User login's own screens. Firm logins are sent back to their dashboard. */
export default async function OwnerLayout({ children }: { children: React.ReactNode }) {
  const o = await requireOwner();
  return (
    <OwnerShell name={o.clientName} questions={await questionCount(o)} user={{ name: o.user.name ?? '', email: o.user.email }}>
      {children}
    </OwnerShell>
  );
}
