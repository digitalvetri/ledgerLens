import { and, clients, eq } from '@ledgerlens/db';
import { audit } from '@ledgerlens/server';
import { apiFirm, HttpError, route } from '@/lib/context';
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
      .set({ ...(b.name ? { name: b.name } : {}), ...(b.code !== undefined ? { code: b.code || null } : {}), ...(b.gstin !== undefined ? { gstin: b.gstin || null } : {}), ...(b.notes !== undefined ? { notes: b.notes } : {}), ...(archive !== undefined ? { archivedAt: archive } : {}) })
      .where(and(eq(clients.firmId, c.firmId), eq(clients.id, id)))
      .returning({ id: clients.id });
    if (rows.length) await audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: archive ? 'client.archive' : 'client.update', entity: 'client', entityId: id });
    return rows;
  });
  if (!r.length) throw new HttpError(404, 'not found');
  return Response.json({ ok: true });
});
