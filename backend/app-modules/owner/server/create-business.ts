import 'server-only';
import { randomToken } from '@ledgerlens/core';
import { clients, eq, firms, system, withFirm } from '@ledgerlens/db';
import { audit } from '@ledgerlens/server';

const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'business';

export type NewBusiness = {
  userId: string;
  userName: string;
  email: string;
  businessName: string;
  gstin?: string | null;
  /** who did it: a platform admin, or the user signing up */
  actorUserId: string;
  action: 'admin.user_login_create' | 'user.sign_up';
  firmSet?: Partial<typeof firms.$inferInsert>;
};

/** Behind a User login: a firm of kind 'user' (already onboarded) that the user owns, with exactly one client, their business. */
export async function createUserBusiness(b: NewBusiness): Promise<{ firmId: string; clientId: string }> {
  const slug = `${slugify(b.businessName)}-${randomToken(3).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 4)}`;
  const firmId = await system.createFirm({ name: b.businessName, slug, userId: b.userId });
  const clientId = await withFirm(firmId, async (tx) => {
    await tx.update(firms).set({ ...b.firmSet, kind: 'user', onboardedAt: new Date(), gstin: b.gstin || null }).where(eq(firms.id, firmId));
    const [cl] = await tx.insert(clients).values({ firmId, name: b.businessName, companyName: b.businessName, gstin: b.gstin || null, contactName: b.userName, email: b.email }).returning({ id: clients.id });
    await audit(tx, { firmId, actorUserId: b.actorUserId, action: b.action, entity: 'firm', entityId: firmId, meta: { email: b.email } });
    return cl!.id;
  });
  return { firmId, clientId };
}
