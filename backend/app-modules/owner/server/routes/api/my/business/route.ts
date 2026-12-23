import { z } from 'zod';
import { audit } from '@ledgerlens/server';
import { and, clients, eq, firms } from '@ledgerlens/db';
import { route } from '../../../../../../shared/server/context';
import { apiOwner } from '../../../../owner';

const schema = z.object({
  name: z.string().trim().min(2).max(120),
  gstin: z.string().trim().toUpperCase().max(15).optional().or(z.literal('')),
  contactName: z.string().trim().max(120).optional().or(z.literal('')),
  phone: z.string().trim().max(30).optional().or(z.literal('')),
  email: z.email().optional().or(z.literal('')),
});

/** User login: their business details (kept on the firm behind the login and its one client). */
export const PUT = route(async (req: Request) => {
  const o = await apiOwner('manage_settings');
  const b = schema.parse(await req.json());
  await o.db(async (tx) => {
    await tx.update(firms).set({ name: b.name, gstin: b.gstin || null }).where(eq(firms.id, o.firmId));
    await tx
      .update(clients)
      .set({ name: b.name, companyName: b.name, gstin: b.gstin || null, contactName: b.contactName || null, phone: b.phone || null, email: b.email || null })
      .where(and(eq(clients.firmId, o.firmId), eq(clients.id, o.clientId)));
    await audit(tx, { firmId: o.firmId, actorUserId: o.user.id, action: 'owner.business_update', entity: 'firm', entityId: o.firmId, meta: {} });
  });
  return Response.json({ ok: true });
});
