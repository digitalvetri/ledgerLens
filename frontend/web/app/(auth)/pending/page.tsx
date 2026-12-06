import { redirect } from 'next/navigation';
import { brand } from '@ledgerlens/config/brand';
import { Card } from '@ledgerlens/ui';
import { getApprovalStatus, getSession, isSuperAdmin } from '@ledgerlens/modules/shared/server/context';
import { SignOutButton } from '@ledgerlens/modules/auth/ui/sign-out';

export const metadata = { title: 'Waiting for approval' };
export const dynamic = 'force-dynamic';

/** Self-registered accounts land here until a platform admin approves them. */
export default async function PendingPage() {
  const s = await getSession();
  if (!s) redirect('/sign-in');
  const status = await getApprovalStatus(s.user.id);
  if (status === 'approved' || isSuperAdmin(s.user)) redirect('/dashboard');
  const rejected = status === 'rejected';
  return (
    <Card className="p-6 sm:p-8">
      <h1 className="text-2xl font-semibold">{rejected ? 'Registration not approved' : 'Waiting for approval'}</h1>
      <p className="mt-3 text-[15px] text-text-2">
        {rejected
          ? `Your ${brand.name} registration (${s.user.email}) was not approved. If you think this is a mistake, contact ${brand.supportEmail}.`
          : `Thanks for registering, ${s.user.name}. A ${brand.name} administrator will review your account (${s.user.email}). You'll get an email as soon as it's approved.`}
      </p>
      <p className="mt-3 text-[13px] text-text-3">Joining an existing organization? Ask its owner to add you from Settings → Members — those accounts work immediately.</p>
      <div className="mt-6"><SignOutButton /></div>
    </Card>
  );
}
