import { z } from 'zod';
import { and, eq, memberships } from '@ledgerlens/db';
import { audit } from '@ledgerlens/server';
import { apiFirm, HttpError, route } from '../../../../../../shared/server/context';

type Ctx = { params: Promise<{ id: string }> };

/** Role changes and ownership transfer (§2.2). Every change is audited. */
export const PATCH = route(async (req: Request, { params }: Ctx) => {
  const { id } = await params;
  const c = await apiFirm('manage_members');
  const b = z.object({ role: z.enum(['owner', 'admin', 'staff', 'viewer']) }).parse(await req.json());
  await c.db(async (tx) => {
    const [m] = await tx.select().from(memberships).where(and(eq(memberships.firmId, c.firmId), eq(memberships.id, id)));
    if (!m) throw new HttpError(404, 'not found');
    if ((m.role === 'owner' || b.role === 'owner' || b.role === 'admin' || m.role === 'admin') && c.role !== 'owner') throw new HttpError(403, 'Only the owner can change admin or owner roles');
    if (m.userId === c.user.id) throw new HttpError(400, 'You cannot change your own role');
    if (b.role === 'owner') {
      // transfer ownership: current owner becomes admin
      await tx.update(memberships).set({ role: 'admin' }).where(and(eq(memberships.firmId, c.firmId), eq(memberships.userId, c.user.id)));
    }
    await tx.update(memberships).set({ role: b.role }).where(eq(memberships.id, id));
    await audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: b.role === 'owner' ? 'member.transfer_ownership' : 'member.role_change', entity: 'membership', entityId: id, meta: { from: m.role, to: b.role } });
  });
  return Response.json({ ok: true });
});

export const DELETE = route(async (_req: Request, { params }: Ctx) => {
  const { id } = await params;
  const c = await apiFirm('manage_members');
  await c.db(async (tx) => {
    const [m] = await tx.select().from(memberships).where(and(eq(memberships.firmId, c.firmId), eq(memberships.id, id)));
    if (!m) throw new HttpError(404, 'not found');
    if (m.role === 'owner') throw new HttpError(400, 'Transfer ownership before removing the owner');
    if (m.role === 'admin' && c.role !== 'owner') throw new HttpError(403, 'Only the owner can remove admins');
    await tx.update(memberships).set({ status: 'disabled', inviteTokenHash: null }).where(eq(memberships.id, id));
    await audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: 'member.remove', entity: 'membership', entityId: id, meta: { role: m.role } });
  });
  return Response.json({ ok: true });
});
