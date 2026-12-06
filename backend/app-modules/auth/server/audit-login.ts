import 'server-only';
import { appDb, eq, system, user, withFirm } from '@ledgerlens/db';
import { audit } from '@ledgerlens/server';

/** Logins are recorded in the audit log of every firm the user belongs to (§15). */
export async function logLogin(userId: string, ip: string | null) {
  const ms = await system.userMemberships(userId);
  for (const m of ms) {
    await withFirm(m.firm_id, (tx) => audit(tx, { firmId: m.firm_id, actorUserId: userId, action: 'auth.login', entity: 'user', entityId: userId, ip }));
  }
}

/** Emails in SUPERADMIN_EMAILS are bootstrap platform admins: their role is set to 'admin' on sign-in. */
export async function promoteBootstrapAdmin(userId: string) {
  const list = (process.env.SUPERADMIN_EMAILS ?? '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
  if (!list.length) return;
  const [u] = await appDb().select({ email: user.email, role: user.role }).from(user).where(eq(user.id, userId));
  if (u && u.role !== 'admin' && list.includes(u.email.toLowerCase())) {
    await appDb().update(user).set({ role: 'admin' }).where(eq(user.id, userId));
    await system.platformAudit({ actorUserId: userId, action: 'platform.admin_bootstrap', entity: 'user', entityId: userId });
  }
}
