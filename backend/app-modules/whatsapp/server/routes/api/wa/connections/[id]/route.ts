import { and, eq, waConnections } from '@ledgerlens/db';
import { audit, evolution } from '@ledgerlens/server';
import { apiFirm, HttpError, route } from '../../../../../../../shared/server/context';

type Ctx = { params: Promise<{ id: string }> };

export const GET = route(async (_req: Request, { params }: Ctx) => {
  const { id } = await params;
  const c = await apiFirm('read');
  const [row] = await c.db((tx) => tx.select().from(waConnections).where(and(eq(waConnections.id, id), eq(waConnections.firmId, c.firmId))));
  if (!row) throw new HttpError(404, 'not found');
  // Health: reconcile our status with Evolution's live state.
  if (row.status !== 'banned') {
    const state = await evolution().connectionState(row.evolutionInstance).catch(() => 'unknown');
    if (state === 'open' && row.status !== 'connected') await c.db((tx) => tx.update(waConnections).set({ status: 'connected', lastSeenAt: new Date() }).where(eq(waConnections.id, id)));
    if (state === 'open') row.status = 'connected';
  }
  return Response.json({ id: row.id, status: row.status, qr: row.status === 'pending_qr' ? row.lastQr : null, phoneNumber: row.phoneNumber, lastSeenAt: row.lastSeenAt });
});

export const DELETE = route(async (_req: Request, { params }: Ctx) => {
  const { id } = await params;
  const c = await apiFirm('manage_whatsapp');
  const [row] = await c.db((tx) => tx.select().from(waConnections).where(and(eq(waConnections.id, id), eq(waConnections.firmId, c.firmId))));
  if (!row) throw new HttpError(404, 'not found');
  const evo = evolution();
  await evo.logout(row.evolutionInstance).catch(() => {});
  await evo.deleteInstance(row.evolutionInstance).catch(() => {});
  // Keep the row (and its groups) so a new number can re-map by group_jid; mark disconnected.
  await c.db(async (tx) => {
    await tx.update(waConnections).set({ status: 'disconnected', disconnectedAt: new Date(), lastQr: null }).where(eq(waConnections.id, id));
    await audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: 'wa.disconnect', entity: 'wa_connection', entityId: id });
  });
  return Response.json({ ok: true });
});
