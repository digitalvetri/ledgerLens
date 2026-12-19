import 'server-only';
import { and, asc, clientGroups, eq, waConnections } from '@ledgerlens/db';
import { audit, evolution, markAppSending, rateLimit } from '@ledgerlens/server';
import { HttpError, type FirmContext } from '../../shared/server/context';

/**
 * Manual, human-clicked message into a client's WhatsApp group (never automatic; ban risk §7).
 * Shares the per-group daily limit with "Ask in group" (20 / group / day). Audited.
 */
export async function sendToClientGroup(c: FirmContext, p: { clientId: string; groupId?: string | null; text: string; action: string; entity: string; entityId: string; meta?: Record<string, unknown>; media?: { base64: string; fileName: string; mimetype: string; caption?: string } }) {
  const row = await c.db(async (tx) => {
    const [r] = await tx
      .select({ groupId: clientGroups.id, jid: clientGroups.groupJid, instance: waConnections.evolutionInstance, status: waConnections.status })
      .from(clientGroups)
      .innerJoin(waConnections, eq(waConnections.id, clientGroups.waConnectionId))
      .where(and(eq(clientGroups.firmId, c.firmId), eq(clientGroups.clientId, p.clientId), p.groupId ? eq(clientGroups.id, p.groupId) : undefined))
      .orderBy(asc(clientGroups.createdAt))
      .limit(1);
    return r;
  });
  if (!row) throw new HttpError(404, 'This client has no WhatsApp group mapped');
  if (row.status !== 'connected') throw new HttpError(409, 'WhatsApp is not connected');
  const day = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  if (!(await rateLimit(`ask:${row.groupId}:${day}`, 20, 86_400))) throw new HttpError(429, 'Limit reached: 20 messages per group per day');
  await markAppSending(row.jid, p.text, p.media?.caption, p.media?.fileName);
  const sent = p.media
    ? await evolution().sendMedia(row.instance, { number: row.jid, mediatype: 'document', ...p.media })
    : await evolution().sendText(row.instance, { number: row.jid, text: p.text });
  await c.db((tx) => audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: p.action, entity: p.entity, entityId: p.entityId, meta: { ...p.meta, text: p.text, groupId: row.groupId, sentMessageId: sent.key?.id ?? null } }));
  return { messageId: sent.key?.id ?? null, groupId: row.groupId };
}
