import { decryptSecret } from '@ledgerlens/core';
import { and, asc, clientGroups, clients, deCompanies, desc, eq, firms, inArray, isNotNull, isNull, shareLinks, waConnections, withFirm, type Tx } from '@ledgerlens/db';
import { audit } from './audit';
import { rateLimit } from './redis';
import { linkState } from './share-links';
import { markAppSending } from './wa-outbox';
import { evolution } from './wa';

/** Why a message to the client's group could not go: status for the web, text for a person. */
export class GroupSendError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/** The client's live report link ("Share with client"), or null when there is none or it is turned off. */
export async function liveClientLinkUrl(tx: Tx, firmId: string, clientId: string): Promise<string | null> {
  const [l] = await tx.select().from(shareLinks)
    .where(and(eq(shareLinks.firmId, firmId), eq(shareLinks.clientId, clientId), eq(shareLinks.mode, 'live'), isNotNull(shareLinks.tokenEnc)))
    .orderBy(desc(shareLinks.createdAt)).limit(1);
  if (!l?.tokenEnc || linkState(l) !== 'active' || !process.env.ENCRYPTION_KEY) return null;
  return `${(process.env.APP_URL ?? 'http://localhost:3000').replace(/\/$/, '')}/c/${decryptSecret(l.tokenEnc, process.env.ENCRYPTION_KEY)}`;
}

/** The client has Books (the same test the link page uses before it shows the dashboard). */
export async function clientHasBooks(tx: Tx, firmId: string, clientId: string): Promise<boolean> {
  const r = await tx.select({ id: deCompanies.id }).from(deCompanies)
    .where(and(eq(deCompanies.firmId, firmId), eq(deCompanies.clientId, clientId), eq(deCompanies.active, true), inArray(deCompanies.space, ['auditos', 'data_entry']), isNull(deCompanies.deletedAt))).limit(1);
  return r.length > 0;
}

/** The message: the link, and how to open it. The password is never written in the group. */
export function linkMessage(p: { clientName: string; firmName: string; url: string; hasLogin: boolean }) {
  return [
    `${p.clientName}: your accounts report from ${p.firmName}`,
    p.url,
    p.hasLogin ? 'Open it with the username and password we gave you.' : 'It always shows your latest figures.',
  ].join('\n');
}

/**
 * Sends the client's report link into their WhatsApp group (the first mapped group). Shares the per-group daily limit
 * with "Ask in group" (20 / group / day). Audited as `action`.
 */
export async function sendClientLinkToGroup(firmId: string, clientId: string, o: { action: string; actorUserId?: string | null }) {
  const row = await withFirm(firmId, async (tx) => {
    const [c] = await tx.select({ name: clients.name, login: clients.portalUsername, firmName: firms.name }).from(clients).innerJoin(firms, eq(firms.id, clients.firmId))
      .where(and(eq(clients.firmId, firmId), eq(clients.id, clientId)));
    if (!c) throw new GroupSendError(404, 'client not found');
    const [g] = await tx.select({ groupId: clientGroups.id, jid: clientGroups.groupJid, instance: waConnections.evolutionInstance, status: waConnections.status })
      .from(clientGroups).innerJoin(waConnections, eq(waConnections.id, clientGroups.waConnectionId))
      .where(and(eq(clientGroups.firmId, firmId), eq(clientGroups.clientId, clientId))).orderBy(asc(clientGroups.createdAt)).limit(1);
    return { c, g, url: await liveClientLinkUrl(tx, firmId, clientId), books: await clientHasBooks(tx, firmId, clientId) };
  });
  // No Books yet: the link would only say "not ready", so nothing is sent.
  if (!row.books) throw new GroupSendError(409, 'This client has no Books yet, so the link would show nothing. It is sent once Books are made.');
  if (!row.url) throw new GroupSendError(400, 'The link is turned off. Make a new link first.');
  if (!row.g) throw new GroupSendError(404, 'This client has no WhatsApp group mapped');
  if (row.g.status !== 'connected') throw new GroupSendError(409, 'WhatsApp is not connected');
  const day = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  if (!(await rateLimit(`ask:${row.g.groupId}:${day}`, 20, 86_400))) throw new GroupSendError(429, 'Limit reached: 20 messages per group per day');
  const text = linkMessage({ clientName: row.c.name, firmName: row.c.firmName, url: row.url, hasLogin: !!row.c.login });
  await markAppSending(row.g.jid, text);
  const sent = await evolution().sendText(row.g.instance, { number: row.g.jid, text });
  const messageId = sent.key?.id ?? null;
  await withFirm(firmId, (tx) => audit(tx, { firmId, actorUserId: o.actorUserId ?? null, action: o.action, entity: 'client', entityId: clientId, meta: { groupId: row.g!.groupId, sentMessageId: messageId } }));
  return { messageId, groupId: row.g.groupId };
}
