import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ButtonLink, Button, Card } from '@ledgerlens/ui';
import { getSession } from '@ledgerlens/modules/shared/server/context';
import { acceptInvite, lookupInvite } from '@ledgerlens/modules/auth/server/invite';

export const metadata = { title: 'Accept invite' };
export const dynamic = 'force-dynamic';

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const inv = await lookupInvite(token);
  const s = await getSession();

  async function accept() {
    'use server';
    const r = await acceptInvite(token);
    if (r === 'invalid') redirect(`/invite/${token}`);
    if (r === 'mismatch') redirect(`/invite/${token}?mismatch=1`);
    redirect('/dashboard');
  }

  return (
    <Card className="p-6 sm:p-8">
      {!inv ? (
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
                <Link className="h-10 text-center text-sm leading-10 underline underline-offset-2" href={`/sign-in?as=company&next=/invite/${token}`}>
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
