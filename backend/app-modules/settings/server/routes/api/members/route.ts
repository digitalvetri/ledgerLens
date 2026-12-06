import { z } from 'zod';
import { randomToken, sha256Hex } from '@ledgerlens/core';
import { eq, memberships, user } from '@ledgerlens/db';
import { audit, firmKeys, sendEmail } from '@ledgerlens/server';
import { emails } from '@ledgerlens/server/emails';
import { apiFirm, HttpError, route } from '../../../../../shared/server/context';

export const POST = route(async (req: Request) => {
  const c = await apiFirm('manage_members');
  const b = z.object({ email: z.email().toLowerCase(), role: z.enum(['admin', 'staff', 'viewer']) }).parse(await req.json());
  if (b.role === 'admin' && c.role !== 'owner') throw new HttpError(403, 'Only the owner can invite admins');
  const token = randomToken(24);
  await c.db(async (tx) => {
    const existing = await tx
      .select({ id: memberships.id, email: user.email, invite: memberships.inviteEmail })
      .from(memberships)
      .leftJoin(user, eq(user.id, memberships.userId))
      .where(eq(memberships.firmId, c.firmId));
    if (existing.some((m) => m.email?.toLowerCase() === b.email || m.invite?.toLowerCase() === b.email)) throw new HttpError(409, 'This person is already a member or invited');
    const [m] = await tx
      .insert(memberships)
      .values({ firmId: c.firmId, role: b.role, status: 'invited', invitedBy: c.user.id, inviteEmail: b.email, inviteTokenHash: sha256Hex(Buffer.from(token)), inviteExpiresAt: new Date(Date.now() + 7 * 86_400_000) })
      .returning();
    await audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: 'member.invite', entity: 'membership', entityId: m!.id, meta: { email: b.email, role: b.role } });
  });
  const mail = await emails.invite({ firmName: c.firm.name, inviter: c.user.name, role: b.role, url: `${process.env.APP_URL}/invite/${token}` });
  const { sender } = await c.db((tx) => firmKeys(tx, c.firmId));
  await sendEmail({ to: [b.email], ...mail }, sender);
  return Response.json({ ok: true }, { status: 201 });
});
