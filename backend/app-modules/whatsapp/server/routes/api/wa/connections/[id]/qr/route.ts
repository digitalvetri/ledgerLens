import { encryptSecret, randomToken, shortId } from '@ledgerlens/core';
import { WEBHOOK_EVENTS } from '@ledgerlens/core/evolution';
import { and, eq, waConnections } from '@ledgerlens/db';
import { audit, evolution, webhookUrl } from '@ledgerlens/server';
import { apiFirm, HttpError, route } from '../../../../../../../../shared/server/context';

/**
 * Re-request a QR (after a disconnect, an expired QR, or a failed pairing).
 *
 * Calling Evolution `/instance/connect` on an instance that is already connecting opens a second Baileys socket for the
 * same session; after a scan the sockets race on the new credentials and WhatsApp rejects the link (401, "Couldn't link
 * device"). So instead of reconnecting in place we tear the old instance down and pair a fresh one, which guarantees a
 * single socket and clean credentials. The row (and its mapped groups) is kept; only the instance name and webhook
 * secret change. Fresh QRs during pairing arrive via the QRCODE_UPDATED webhook, so the panel never needs to call this
 * just to rotate the code.
 */
export const POST = route(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const c = await apiFirm('manage_whatsapp');
  const [row] = await c.db((tx) => tx.select().from(waConnections).where(and(eq(waConnections.id, id), eq(waConnections.firmId, c.firmId))));
  if (!row) throw new HttpError(404, 'not found');
  const evo = evolution();

  if ((await evo.connectionState(row.evolutionInstance).catch(() => 'unknown')) === 'open') {
    return Response.json({ qr: null, status: 'connected' });
  }

  await evo.logout(row.evolutionInstance).catch(() => {});
  await evo.deleteInstance(row.evolutionInstance).catch(() => {});

  const instance = `firm_${c.firmId.replace(/-/g, '')}_${shortId(6)}`;
  const secret = randomToken(32);
  // Point the row at the new instance before Evolution can fire webhooks for it.
  await c.db(async (tx) => {
    await tx
      .update(waConnections)
      .set({ evolutionInstance: instance, webhookSecret: encryptSecret(secret, process.env.ENCRYPTION_KEY!), status: 'pending_qr', lastQr: null, disconnectedAt: null })
      .where(eq(waConnections.id, id));
    await audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: 'wa.reconnect', entity: 'wa_connection', entityId: id });
  });
  const created = await evo.createInstance(instance);
  await evo.setWebhook(instance, { url: webhookUrl(row.id), secret, events: [...WEBHOOK_EVENTS] });
  const qr = created.qrcode?.base64 ?? null;
  if (qr) await c.db((tx) => tx.update(waConnections).set({ lastQr: qr }).where(eq(waConnections.id, id)));
  return Response.json({ qr, status: 'pending_qr' });
});
