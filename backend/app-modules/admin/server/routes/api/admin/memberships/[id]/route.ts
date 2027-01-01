import { z } from 'zod';
import { and, appDb, eq, memberships, user, withFirm } from '@ledgerlens/db';
import { audit } from '@ledgerlens/server';
import { apiSuperAdmin, platformAudit } from '../../../../../admin';
import { assertAnotherOwner } from '../../../../../admin-members';
import { HttpError, route } from '../../../../../../../shared/server/context';

type Ctx = { params: Promise<{ id: string }> };

/** Whose membership it is, for the audit log. */
async function emailOf(firmId: string, id: string) {
  const [m] = await withFirm(firmId, (tx) => tx.select({ userId: memberships.userId }).from(memberships).where(and(eq(memberships.firmId, firmId), eq(memberships.id, id))));
  const [u] = m?.userId ? await appDb().select({ email: user.email }).from(user).where(eq(user.id, m.userId)) : [];
  return u ? { email: u.email } : {};
}

/** Change a member's firm role (platform admin). A firm always keeps at least one owner. */
export const PATCH = route(async (req: Request, { params }: Ctx) => {
  const { id } = await params;
  const s = await apiSuperAdmin();
  const b = z.object({ firmId: z.uuid(), role: z.enum(['owner', 'admin', 'staff', 'viewer']) }).parse(await req.json());
  await withFirm(b.firmId, async (tx) => {
    const [m] = await tx.select().from(memberships).where(and(eq(memberships.firmId, b.firmId), eq(memberships.id, id)));
    if (!m) throw new HttpError(404, 'membership not found');
    if (m.role === 'owner' && b.role !== 'owner') await assertAnotherOwner(tx, b.firmId, id);
    await tx.update(memberships).set({ role: b.role }).where(eq(memberships.id, id));
    await audit(tx, { firmId: b.firmId, actorUserId: s.user.id, action: 'admin.member_role', entity: 'membership', entityId: id, meta: { from: m.role, to: b.role, by: 'platform admin' } });
  });
  await platformAudit({ actorUserId: s.user.id, action: 'admin.member_role', entity: 'membership', entityId: id, meta: { firmId: b.firmId, role: b.role, ...(await emailOf(b.firmId, id)) } });
  return Response.json({ ok: true });
});

/** Remove a member from a firm (membership disabled; the user account stays). */
export const DELETE = route(async (req: Request, { params }: Ctx) => {
  const { id } = await params;
  const s = await apiSuperAdmin();
  const firmId = z.uuid().parse(new URL(req.url).searchParams.get('firmId'));
  await withFirm(firmId, async (tx) => {
    const [m] = await tx.select().from(memberships).where(and(eq(memberships.firmId, firmId), eq(memberships.id, id)));
    if (!m) throw new HttpError(404, 'membership not found');
    if (m.role === 'owner') await assertAnotherOwner(tx, firmId, id);
    await tx.update(memberships).set({ status: 'disabled', inviteTokenHash: null }).where(eq(memberships.id, id));
    await audit(tx, { firmId, actorUserId: s.user.id, action: 'admin.member_remove', entity: 'membership', entityId: id, meta: { role: m.role, by: 'platform admin' } });
  });
  await platformAudit({ actorUserId: s.user.id, action: 'admin.member_remove', entity: 'membership', entityId: id, meta: { firmId, ...(await emailOf(firmId, id)) } });
  return Response.json({ ok: true });
});
