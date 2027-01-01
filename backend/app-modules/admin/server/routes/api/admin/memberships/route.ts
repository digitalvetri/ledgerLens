import { z } from 'zod';
import { and, appDb, eq, memberships, system, user, withFirm } from '@ledgerlens/db';
import { audit } from '@ledgerlens/server';
import { apiSuperAdmin, platformAudit } from '../../../../admin';
import { HttpError, route } from '../../../../../../shared/server/context';

const schema = z.object({ firmId: z.uuid(), email: z.email().toLowerCase(), role: z.enum(['owner', 'admin', 'staff', 'viewer']) });

/** Add an existing user to a firm (platform admin). Re-activates a disabled membership. */
export const POST = route(async (req: Request) => {
  const s = await apiSuperAdmin();
  const b = schema.parse(await req.json());
  if (!(await system.firmExists(b.firmId))) throw new HttpError(404, 'firm not found');
  const [u] = await appDb().select({ id: user.id }).from(user).where(eq(user.email, b.email));
  if (!u) throw new HttpError(404, 'No user with that email — create the user first (All logins → New user).');
  const id = await withFirm(b.firmId, async (tx) => {
    const [existing] = await tx.select().from(memberships).where(and(eq(memberships.firmId, b.firmId), eq(memberships.userId, u.id)));
    let membershipId: string;
    if (existing) {
      if (existing.status === 'active') throw new HttpError(409, 'Already a member of this firm');
      await tx.update(memberships).set({ status: 'active', role: b.role }).where(eq(memberships.id, existing.id));
      membershipId = existing.id;
    } else {
      const [m] = await tx.insert(memberships).values({ firmId: b.firmId, userId: u.id, role: b.role, status: 'active', invitedBy: s.user.id }).returning({ id: memberships.id });
      membershipId = m!.id;
    }
    await audit(tx, { firmId: b.firmId, actorUserId: s.user.id, action: 'admin.member_add', entity: 'membership', entityId: membershipId, meta: { email: b.email, role: b.role, by: 'platform admin' } });
    return membershipId;
  });
  await platformAudit({ actorUserId: s.user.id, action: 'admin.member_add', entity: 'membership', entityId: id, meta: { firmId: b.firmId, email: b.email, role: b.role } });
  return Response.json({ id }, { status: 201 });
});
