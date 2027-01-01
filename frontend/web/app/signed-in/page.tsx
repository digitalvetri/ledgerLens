import { redirect } from 'next/navigation';
import { safeNext } from '@ledgerlens/core/safe-next';
import { getSession, isSuperAdmin } from '@ledgerlens/modules/shared/server/context';

export const dynamic = 'force-dynamic';

/** After "User" sign-in: a platform admin opens the User login admin, everyone else the page they wanted or their own books. */
export default async function SignedIn({ searchParams }: { searchParams: Promise<{ next?: string | string[] }> }) {
  const s = await getSession();
  if (!s) redirect('/sign-in');
  const { next } = await searchParams;
  const wanted = safeNext(typeof next === 'string' ? next : null);
  const toAdmin = /^\/admin(\/|\?|$)/.test(wanted);
  if (isSuperAdmin(s.user)) redirect(toAdmin ? wanted : '/admin/user-logins');
  redirect(toAdmin ? '/dashboard' : wanted);
}
