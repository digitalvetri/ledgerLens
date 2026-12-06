import { and, clientGroups, clients, eq } from '@ledgerlens/db';
import { audit } from '@ledgerlens/server';
import { apiFirm, HttpError, route } from '../../../../../../shared/server/context';
import { clientSchema } from '../route';

type Ctx = { params: Promise<{ id: string }> };

export const PATCH = route(async (req: Request, { params }: Ctx) => {
  const { id } = await params;
  const c = await apiFirm('manage_clients');
  const body = (await req.json()) as Record<string, unknown>;
  const b = clientSchema.partial().parse(body);
  const archive = body.archived === true ? new Date() : body.archived === false ? null : undefined;
  const r = await c.db(async (tx) => {
    const rows = await tx
      .update(clients)
      .set({ ...(b.name ? { name: b.name } : {}), ...(b.code !== undefined ? { code: b.code || null } : {}), ...(b.gstin !== undefined ? { gstin: b.gstin || null } : {}), ...(b.notes !== undefined ? { notes: b.notes } : {}), ...(b.company_name !== undefined ? { companyName: b.company_name || null } : {}), ...(b.contact_name !== undefined ? { contactName: b.contact_name || null } : {}), ...(b.email !== undefined ? { email: b.email || null } : {}), ...(b.phone !== undefined ? { phone: b.phone || null } : {}), ...(archive !== undefined ? { archivedAt: archive } : {}) })
      .where(and(eq(clients.firmId, c.firmId), eq(clients.id, id)))
      .returning({ id: clients.id });
    // Removing (archiving) a client also unmaps its WhatsApp groups: capture for them stops (the webhook ignores
    // groups without a client) and they show up as unmapped on Map groups. Its ledger history is kept.
    if (rows.length && archive) {
      await tx.update(clientGroups).set({ clientId: null }).where(and(eq(clientGroups.firmId, c.firmId), eq(clientGroups.clientId, id)));
    }
    if (rows.length) await audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: archive ? 'client.archive' : 'client.update', entity: 'client', entityId: id });
    return rows;
  });
  if (!r.length) throw new HttpError(404, 'not found');
  return Response.json({ ok: true });
});
