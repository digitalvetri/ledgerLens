import { z } from 'zod';
import { randomToken } from '@ledgerlens/core';
import { appDb, eq, firms, system, user, withFirm } from '@ledgerlens/db';
import { apiSuperAdmin, platformAudit } from '../../../../admin';
import { HttpError, route } from '../../../../../../shared/server/context';

const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'firm';

/** Create a firm for an existing user, who becomes its owner (platform admin). */
export const POST = route(async (req: Request) => {
  const s = await apiSuperAdmin();
  const b = z.object({ name: z.string().trim().min(2).max(120), ownerEmail: z.email().toLowerCase(), gstin: z.string().trim().toUpperCase().max(15).optional().or(z.literal('')) }).parse(await req.json());
  const [owner] = await appDb().select({ id: user.id }).from(user).where(eq(user.email, b.ownerEmail));
  if (!owner) throw new HttpError(404, 'No user with that email — create the owner first (All logins → New user).');
  const slug = `${slugify(b.name)}-${randomToken(3).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 4)}`;
  const firmId = await system.createFirm({ name: b.name, slug, userId: owner.id });
  if (b.gstin) await withFirm(firmId, (tx) => tx.update(firms).set({ gstin: b.gstin }).where(eq(firms.id, firmId)));
  await platformAudit({ actorUserId: s.user.id, action: 'admin.firm_create', entity: 'firm', entityId: firmId, meta: { name: b.name, owner: b.ownerEmail } });
  return Response.json({ id: firmId }, { status: 201 });
});
