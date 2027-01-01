import { z } from 'zod';
import { appDb, eq, system, user } from '@ledgerlens/db';
import { notifyApproved } from '../../../../../../../auth/server/approval';
import { auth } from '../../../../../../../auth/server/auth';
import { apiSuperAdmin, authHeaders, ba, platformAudit } from '../../../../../admin';
import { HttpError, route } from '../../../../../../../shared/server/context';

type Ctx = { params: Promise<{ id: string }> };

const action = z.discriminatedUnion('action', [
  z.object({ action: z.literal('update'), name: z.string().trim().min(2).max(120).optional(), email: z.email().toLowerCase().optional() }),
  z.object({ action: z.literal('set_role'), role: z.enum(['user', 'admin']) }),
  z.object({ action: z.literal('ban'), reason: z.string().trim().max(300).optional(), days: z.number().int().min(1).max(3650).optional() }),
  z.object({ action: z.literal('unban') }),
  z.object({ action: z.literal('set_password'), password: z.string().min(10).max(128) }),
  z.object({ action: z.literal('send_reset') }),
  z.object({ action: z.literal('revoke_sessions') }),
  z.object({ action: z.literal('approve') }),
  z.object({ action: z.literal('reject') }),
]);

/** All account actions for one user (platform admin). Every action is written to the platform audit log. */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const { id } = await params;
  const s = await apiSuperAdmin();
  const b = action.parse(await req.json());
  const self = id === s.user.id;
  if (self && ['set_role', 'ban'].includes(b.action)) throw new HttpError(400, 'You cannot change your own platform role or ban yourself');
  const headers = await authHeaders();
  const target = await ba(auth.api.getUser({ headers, query: { id } }));
  switch (b.action) {
    case 'update':
      await ba(auth.api.adminUpdateUser({ headers, body: { userId: id, data: { ...(b.name ? { name: b.name } : {}), ...(b.email ? { email: b.email } : {}) } } }));
      break;
    case 'set_role':
      await ba(auth.api.setRole({ headers, body: { userId: id, role: b.role } }));
      break;
    case 'ban':
      await ba(auth.api.banUser({ headers, body: { userId: id, banReason: b.reason || undefined, banExpiresIn: b.days ? b.days * 86400 : undefined } }));
      break;
    case 'unban':
      await ba(auth.api.unbanUser({ headers, body: { userId: id } }));
      break;
    case 'set_password':
      await ba(auth.api.setUserPassword({ headers, body: { userId: id, newPassword: b.password } }));
      break;
    case 'send_reset':
      await ba(auth.api.requestPasswordReset({ body: { email: target.email, redirectTo: '/reset-password' } }));
      break;
    case 'revoke_sessions':
      await ba(auth.api.revokeUserSessions({ headers, body: { userId: id } }));
      break;
    case 'approve':
      await appDb().update(user).set({ approvalStatus: 'approved' }).where(eq(user.id, id));
      await notifyApproved({ email: target.email, name: target.name });
      break;
    case 'reject':
      await appDb().update(user).set({ approvalStatus: 'rejected' }).where(eq(user.id, id));
      await ba(auth.api.revokeUserSessions({ headers, body: { userId: id } }));
      break;
  }
  const meta = b.action === 'set_password' ? {} : { ...b, action: undefined };
  await platformAudit({ actorUserId: s.user.id, action: `admin.user_${b.action}`, entity: 'user', entityId: id, meta: { email: target.email, ...(b.action === 'update' && b.email ? { was: target.email } : {}), ...meta } });
  return Response.json({ ok: true });
});

/** Delete a user. Blocked while they are the only owner of a firm (transfer ownership first). */
export const DELETE = route(async (_req: Request, { params }: Ctx) => {
  const { id } = await params;
  const s = await apiSuperAdmin();
  if (id === s.user.id) throw new HttpError(400, 'You cannot delete your own account here');
  const ms = await system.adminUserMemberships(id);
  for (const m of ms.filter((x) => x.role === 'owner' && x.status === 'active')) {
    const { withFirm, memberships, and, eq, ne } = await import('@ledgerlens/db');
    const others = await withFirm(m.firm_id, (tx) => tx.select({ id: memberships.id }).from(memberships).where(and(eq(memberships.firmId, m.firm_id), eq(memberships.role, 'owner'), eq(memberships.status, 'active'), ne(memberships.id, m.membership_id))));
    if (!others.length) throw new HttpError(409, `${m.firm_name} has no other owner. Make someone else owner of that firm first.`);
  }
  const headers = await authHeaders();
  const target = await ba(auth.api.getUser({ headers, query: { id } }));
  await ba(auth.api.removeUser({ headers, body: { userId: id } }));
  await platformAudit({ actorUserId: s.user.id, action: 'admin.user_delete', entity: 'user', entityId: id, meta: { email: target.email, firms: ms.map((m) => m.firm_name) } });
  return Response.json({ ok: true });
});
