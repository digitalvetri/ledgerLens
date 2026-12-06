import { z } from 'zod';
import { clients } from '@ledgerlens/db';
import { audit } from '@ledgerlens/server';
import { apiFirm, route } from '../../../../../shared/server/context';

export const clientSchema = z.object({
  name: z.string().trim().min(2).max(120),
  code: z.string().trim().max(20).optional().or(z.literal('')),
  gstin: z.string().trim().toUpperCase().regex(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, 'Enter a valid GSTIN').optional().or(z.literal('')),
  notes: z.string().max(2000).optional(),
  company_name: z.string().trim().max(160).optional().or(z.literal('')),
  contact_name: z.string().trim().max(120).optional().or(z.literal('')),
  email: z.string().trim().toLowerCase().email('Enter a valid email').max(200).optional().or(z.literal('')),
  phone: z.string().trim().regex(/^[+0-9 ()-]{6,20}$/, 'Enter a valid phone number').optional().or(z.literal('')),
});

export const POST = route(async (req: Request) => {
  const c = await apiFirm('manage_clients');
  const b = clientSchema.parse(await req.json());
  const row = await c.db(async (tx) => {
    const [r] = await tx.insert(clients).values({ firmId: c.firmId, name: b.name, code: b.code || null, gstin: b.gstin || null, notes: b.notes ?? null, companyName: b.company_name || null, contactName: b.contact_name || null, email: b.email || null, phone: b.phone || null }).returning();
    await audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: 'client.create', entity: 'client', entityId: r!.id });
    return r!;
  });
  return Response.json({ id: row.id }, { status: 201 });
});
