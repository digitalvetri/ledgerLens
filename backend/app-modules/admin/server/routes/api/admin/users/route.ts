import { z } from 'zod';
import { randomToken } from '@ledgerlens/core';
import { appDb, eq, memberships, system, user, withFirm } from '@ledgerlens/db';
import { audit } from '@ledgerlens/server';
import { auth } from '../../../../../../auth/server/auth';
import { apiSuperAdmin, authHeaders, ba, platformAudit } from '../../../../admin';
import { HttpError, route } from '../../../../../../shared/server/context';

const schema = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.email().toLowerCase(),
  password: z.string().min(10).max(128).optional().or(z.literal('')),
  platformRole: z.enum(['user', 'admin']).default('user'),
  firmId: z.uuid().optional().or(z.literal('')),
  firmRole: z.enum(['owner', 'admin', 'staff', 'viewer']).default('staff'),
});

/**
 * Create a user (platform admin). Without a password the user gets an email link to choose one.
 * Optionally adds them to a firm with a role.
 */
export const POST = route(async (req: Request) => {
  const s = await apiSuperAdmin();
  const b = schema.parse(await req.json());
  if (b.firmId && !(await system.firmExists(b.firmId))) throw new HttpError(404, 'firm not found');
  const setOwnPassword = !b.password;
  const created = await ba(
    auth.api.createUser({
      headers: await authHeaders(),
      body: { email: b.email, name: b.name, password: b.password || randomToken(24), role: b.platformRole },
    }),
  );
  const userId = created.user.id;
  await appDb().update(user).set({ approvalStatus: 'approved', emailVerified: true }).where(eq(user.id, userId)); // created by an admin, who vouches for the address
  if (b.firmId) {
    await withFirm(b.firmId, async (tx) => {
      await tx.insert(memberships).values({ firmId: b.firmId!, userId, role: b.firmRole, status: 'active', invitedBy: s.user.id });
      await audit(tx, { firmId: b.firmId!, actorUserId: s.user.id, action: 'admin.member_add', entity: 'membership', entityId: userId, meta: { role: b.firmRole, by: 'platform admin' } });
    });
  }
  if (setOwnPassword) await ba(auth.api.requestPasswordReset({ body: { email: b.email, redirectTo: '/reset-password' } }));
  await platformAudit({ actorUserId: s.user.id, action: 'admin.user_create', entity: 'user', entityId: userId, meta: { email: b.email, platformRole: b.platformRole, firmId: b.firmId || null, firmRole: b.firmId ? b.firmRole : null, setupEmail: setOwnPassword } });
  return Response.json({ id: userId, setupEmailSent: setOwnPassword }, { status: 201 });
});
