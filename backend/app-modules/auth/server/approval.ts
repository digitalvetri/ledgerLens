import 'server-only';
import { appDb, eq, or, user } from '@ledgerlens/db';
import { sendEmail } from '@ledgerlens/server';
import { emails } from '@ledgerlens/server/emails';
import { env } from '../../shared/server/env';

export async function platformAdminExists() {
  const [a] = await appDb().select({ id: user.id }).from(user).where(eq(user.role, 'admin')).limit(1);
  return !!a;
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
