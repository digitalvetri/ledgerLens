import { z } from 'zod';
import { encryptSecret } from '@ledgerlens/core';
import { appDb, eq, user } from '@ledgerlens/db';
import { createUserBusiness } from '../../../../../../owner/server/create-business';
import { auth } from '../../../../../../auth/server/auth';
import { hint, verifyAnthropicKey } from '../../../../../../settings/server/api-keys';
import { apiSuperAdmin, authHeaders, ba, platformAudit } from '../../../../admin';
import { HttpError, route } from '../../../../../../shared/server/context';

export const userLoginSchema = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.email().toLowerCase(),
  password: z.string().min(10).max(128),
  businessName: z.string().trim().min(2).max(120),
  gstin: z.string().trim().toUpperCase().max(15).optional().or(z.literal('')),
  anthropicKey: z.string().trim().optional().or(z.literal('')),
});

/**
 * Create a User login (platform admin): a business that keeps its own books with no accounting firm.
 * Behind it: a firm of kind 'user' (already onboarded) that the user owns, with exactly one client — their business.
 * The user only sees the simple /my screens; the usual pipeline (captions, Ledger, Books) runs in the background.
 */
export const POST = route(async (req: Request) => {
  const s = await apiSuperAdmin();
  const b = userLoginSchema.parse(await req.json());
  const [taken] = await appDb().select({ id: user.id }).from(user).where(eq(user.email, b.email));
  if (taken) throw new HttpError(409, 'A user with this email already exists.');
  let keyEnc: string | null = null;
  if (b.anthropicKey) {
    const v = await verifyAnthropicKey(b.anthropicKey);
    if (!v.ok) throw new HttpError(400, v.error, { field: 'anthropicKey' });
    keyEnc = encryptSecret(b.anthropicKey, process.env.ENCRYPTION_KEY!);
  }
  const created = await ba(auth.api.createUser({ headers: await authHeaders(), body: { email: b.email, name: b.name, password: b.password, role: 'user' } }));
  const userId = created.user.id;
  await appDb().update(user).set({ approvalStatus: 'approved', emailVerified: true }).where(eq(user.id, userId));
  const { firmId, clientId } = await createUserBusiness({
    userId, userName: b.name, email: b.email, businessName: b.businessName, gstin: b.gstin, actorUserId: s.user.id, action: 'admin.user_login_create',
    firmSet: keyEnc ? { anthropicKeyEnc: keyEnc, anthropicKeyHint: hint(b.anthropicKey!), anthropicKeyVerifiedAt: new Date() } : {},
  });
  await platformAudit({ actorUserId: s.user.id, action: 'admin.user_login_create', entity: 'firm', entityId: firmId, meta: { business: b.businessName, owner: b.email } });
  return Response.json({ id: firmId, userId, clientId }, { status: 201 });
});
