import { encryptSecret, randomToken, shortId } from '@ledgerlens/core';
import { desc, eq, waConnections } from '@ledgerlens/db';
import { audit, evolution, webhookUrl } from '@ledgerlens/server';
import { WEBHOOK_EVENTS } from '@ledgerlens/core/evolution';
import { apiFirm, route } from '../../../../../../shared/server/context';

export const GET = route(async () => {
  const c = await apiFirm('read');
  const rows = await c.db((tx) =>
    tx
      .select({ id: waConnections.id, status: waConnections.status, phoneNumber: waConnections.phoneNumber, displayName: waConnections.displayName, lastSeenAt: waConnections.lastSeenAt, lastQr: waConnections.lastQr, createdAt: waConnections.createdAt })
      .from(waConnections)
      .where(eq(waConnections.firmId, c.firmId))
      .orderBy(desc(waConnections.createdAt)),
  );
  return Response.json({ connections: rows });
});

/** §7.1 Connect WhatsApp: create Evolution instance → set webhook → return QR. */
export const POST = route(async () => {
  const c = await apiFirm('manage_whatsapp');
  const key = process.env.ENCRYPTION_KEY!;
  const instance = `firm_${c.firmId.replace(/-/g, '')}_${shortId(6)}`;
  const secret = randomToken(32);
  const conn = await c.db(async (tx) => {
    const [row] = await tx
      .insert(waConnections)
      .values({ firmId: c.firmId, evolutionInstance: instance, webhookSecret: encryptSecret(secret, key), status: 'pending_qr' })
      .returning();
    await audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: 'wa.create', entity: 'wa_connection', entityId: row!.id });
    return row!;
  });
  const evo = evolution();
  const created = await evo.createInstance(instance);
  await evo.setWebhook(instance, { url: webhookUrl(conn.id), secret, events: [...WEBHOOK_EVENTS] });
  const qr = created.qrcode?.base64 ?? (await evo.connect(instance)).base64 ?? null;
  await c.db((tx) => tx.update(waConnections).set({ lastQr: qr }).where(eq(waConnections.id, conn.id)));
  return Response.json({ connection: { id: conn.id, status: 'pending_qr', qr } }, { status: 201 });
});
