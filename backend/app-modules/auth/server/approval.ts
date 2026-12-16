import 'server-only';
import { appDb, eq, or, user } from '@ledgerlens/db';
import { sendEmail } from '@ledgerlens/server';
import { emails } from '@ledgerlens/server/emails';
import { env } from '../../shared/server/env';

/** The account's name and email while it still waits for approval, else null. */
export async function getRegistrationToReview(userId: string) {
  const [u] = await appDb().select({ name: user.name, email: user.email, status: user.approvalStatus }).from(user).where(eq(user.id, userId));
  return u?.status === 'pending' ? { name: u.name, email: u.email } : null;
}

/** Emails every platform admin that a new self-registered account is waiting for approval. */
export async function notifyAdminsOfRegistration(u: { name: string; email: string }) {
  const admins = await appDb().select({ email: user.email }).from(user).where(or(eq(user.role, 'admin')));
  const to = [...new Set([...admins.map((a) => a.email), ...env().SUPERADMIN_EMAILS])];
  const m = await emails.registrationPending({ name: u.name, email: u.email, url: `${env().APP_URL}/admin/users?filter=pending` });
  await sendEmail({ to, ...m }).catch(() => {});
}

export async function notifyApproved(u: { email: string; name: string }) {
  const m = await emails.accountApproved({ name: u.name, url: `${env().APP_URL}/sign-in` });
  await sendEmail({ to: [u.email], ...m }).catch(() => {});
}
