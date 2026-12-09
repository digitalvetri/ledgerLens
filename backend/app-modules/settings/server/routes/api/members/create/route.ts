import { randomUUID } from 'node:crypto';
import { hash } from '@node-rs/argon2';
import { z } from 'zod';
import { randomToken } from '@ledgerlens/core';
import { account, and, appDb, eq, memberships, user } from '@ledgerlens/db';
import { audit, firmKeys, sendEmail } from '@ledgerlens/server';
import { emails } from '@ledgerlens/server/emails';
import { auth } from '../../../../../../auth/server/auth';
import { apiFirm, HttpError, route } from '../../../../../../shared/server/context';

const schema = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.email().toLowerCase(),
  role: z.enum(['admin', 'staff', 'viewer']),
  password: z.string().min(10).max(128).optional().or(z.literal('')),
});

/**
 * The organization's main user (owner, or an admin) creates a member account directly. These accounts are active
 * immediately — no platform-admin approval — and belong to this organization. Without a password, the member is
 * emailed a link to choose one. An existing account with that email is simply added to the organization.
 */
export const POST = route(async (req: Request) => {
  const c = await apiFirm('manage_members');
  const b = schema.parse(await req.json());
  if (b.role === 'admin' && c.role !== 'owner') throw new HttpError(403, 'Only the owner can create admins');
  const db = appDb();
  let [u] = await db.select({ id: user.id, name: user.name }).from(user).where(eq(user.email, b.email));
  const isNew = !u;
  if (!u) {
    const id = randomUUID();
    const now = new Date();
    await db.insert(user).values({ id, name: b.name, email: b.email, emailVerified: true, approvalStatus: 'approved', role: 'user', createdAt: now, updatedAt: now });
    await db.insert(account).values({
      id: randomUUID(),
      accountId: id,
      providerId: 'credential',
      userId: id,
      password: await hash(b.password || randomToken(24), { algorithm: 2, memoryCost: 19456, timeCost: 2, parallelism: 1 }),
      createdAt: now,
      updatedAt: now,
    });
    u = { id, name: b.name };
  } else {
    await db.update(user).set({ approvalStatus: 'approved' }).where(eq(user.id, u.id)); // sponsored by this organization
  }
  await c.db(async (tx) => {
    const [existing] = await tx.select().from(memberships).where(and(eq(memberships.firmId, c.firmId), eq(memberships.userId, u!.id)));
    if (existing?.status === 'active') throw new HttpError(409, 'Already a member of this organization');
    if (existing) await tx.update(memberships).set({ status: 'active', role: b.role }).where(eq(memberships.id, existing.id));
    else await tx.insert(memberships).values({ firmId: c.firmId, userId: u!.id, role: b.role, status: 'active', invitedBy: c.user.id });
    await audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: 'member.create', entity: 'user', entityId: u!.id, meta: { email: b.email, role: b.role, newAccount: isNew } });
  });
  const setPassword = isNew && !b.password;
  if (setPassword) await auth.api.requestPasswordReset({ body: { email: b.email, redirectTo: '/reset-password' } });
  else {
    const { sender } = await c.db((tx) => firmKeys(tx, c.firmId));
    const m = await emails.memberCreated({ name: u.name, firmName: c.firm.name, role: b.role, url: `${process.env.APP_URL}/sign-in`, setPassword: false });
    await sendEmail({ to: [b.email], ...m }, sender).catch(() => {});
  }
  return Response.json({ ok: true, newAccount: isNew, setupEmailSent: setPassword }, { status: 201 });
});
