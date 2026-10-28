import Link from 'next/link';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { appDb, eq, memberships, system, user, withFirm } from '@ledgerlens/db';
import { sha256Hex } from '@ledgerlens/core';
import { audit } from '@ledgerlens/server';
import { ButtonLink, Button, Card } from '@ledgerlens/ui';
import { FIRM_COOKIE, getSession } from '@/lib/context';

export const metadata = { title: 'Accept invite' };
export const dynamic = 'force-dynamic';

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const inv = await system.inviteLookup(sha256Hex(Buffer.from(token)));
  const s = await getSession();
  const expired = !inv || inv.expires_at.getTime() < Date.now();

  async function accept() {
    'use server';
    const session = await getSession();
    const i = await system.inviteLookup(sha256Hex(Buffer.from(token)));
    if (!session || !i || i.expires_at.getTime() < Date.now()) redirect(`/invite/${token}`);
    if (i.invite_email.toLowerCase() !== session.user.email.toLowerCase()) redirect(`/invite/${token}?mismatch=1`);
    // An invitation from an organization approves the account (no platform-admin review needed).
    await appDb().update(user).set({ approvalStatus: 'approved' }).where(eq(user.id, session.user.id));
    await withFirm(i.firm_id, async (tx) => {
      await tx
        .update(memberships)
        .set({ userId: session.user.id, status: 'active', inviteTokenHash: null, inviteExpiresAt: null })
        .where(eq(memberships.id, i.membership_id));
      await audit(tx, { firmId: i.firm_id, actorUserId: session.user.id, action: 'member.join', entity: 'membership', entityId: i.membership_id, meta: { role: i.role } });
    });
    (await cookies()).set(FIRM_COOKIE, i.firm_id, { httpOnly: true, sameSite: 'lax', path: '/' });
    redirect('/dashboard');
  }

  return (
    <Card className="p-6 sm:p-8">
      {expired ? (
        <>
          <h1 className="text-2xl font-semibold">Invite not valid</h1>
          <p className="mt-2 text-text-2">This invite has expired or was already used. Ask your firm admin to send a new one.</p>
        </>
      ) : (
        <>
          <h1 className="text-2xl font-semibold">Join {inv.firm_name}</h1>
          <p className="mt-2 text-text-2">
            You&apos;ve been invited as <strong className="text-text">{inv.role}</strong> ({inv.invite_email}).
          </p>
          <div className="mt-6 flex flex-col gap-2">
            {s ? (
              s.user.email.toLowerCase() === inv.invite_email.toLowerCase() ? (
                <form action={accept}>
                  <Button type="submit" variant="accent" className="w-full">Accept invite</Button>
                </form>
              ) : (
                <p role="alert" className="text-sm text-bad">
                  You are signed in as {s.user.email}. Sign in as {inv.invite_email} to accept.
                </p>
              )
            ) : (
              <>
                <ButtonLink variant="accent" href={`/sign-up?next=/invite/${token}`}>Create account to accept</ButtonLink>
                <Link className="h-10 text-center text-sm leading-10 underline underline-offset-2" href={`/sign-in?next=/invite/${token}`}>
                  I already have an account
                </Link>
              </>
            )}
          </div>
        </>
      )}
    </Card>
  );
}
