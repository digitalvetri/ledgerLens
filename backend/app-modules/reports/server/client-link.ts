import 'server-only';
import { and, desc, eq, isNotNull, isNull, shareLinks, type Tx } from '@ledgerlens/db';
import { decryptSecret, presetRange } from '@ledgerlens/core';
import { audit, linkState } from '@ledgerlens/server';
import { env } from '../../shared/server/env';
import { createShareLink, shareUrl } from './share';

/**
 * "Share with client": each client has one live link (all banks, latest numbers, the client may change the period).
 * Its token is kept encrypted so the link can be copied again any time. "New link" replaces it; "Turn off" revokes it.
 */
export interface ClientLink {
  id: string;
  on: boolean;
  url: string | null;
  createdAt: string;
  views: number;
  lastViewedAt: string | null;
}

async function latest(tx: Tx, firmId: string, clientId: string) {
  const [l] = await tx
    .select()
    .from(shareLinks)
    .where(and(eq(shareLinks.firmId, firmId), eq(shareLinks.clientId, clientId), eq(shareLinks.mode, 'live'), isNotNull(shareLinks.tokenEnc)))
    .orderBy(desc(shareLinks.createdAt))
    .limit(1);
  return l ?? null;
}

function view(l: typeof shareLinks.$inferSelect): ClientLink {
  const on = linkState(l) === 'active';
  return {
    id: l.id,
    on,
    url: on && l.tokenEnc ? shareUrl(decryptSecret(l.tokenEnc, env().ENCRYPTION_KEY)) : null,
    createdAt: l.createdAt.toISOString(),
    views: l.viewCount,
    lastViewedAt: l.lastViewedAt?.toISOString() ?? null,
  };
}

/** The client's link, or null if they never had one. A link that was turned off stays off. */
export async function getClientLink(tx: Tx, firmId: string, clientId: string): Promise<ClientLink | null> {
  const l = await latest(tx, firmId, clientId);
  return l ? view(l) : null;
}

async function turnOffAll(tx: Tx, firmId: string, clientId: string) {
  return tx
    .update(shareLinks)
    .set({ revokedAt: new Date() })
    .where(and(eq(shareLinks.firmId, firmId), eq(shareLinks.clientId, clientId), isNotNull(shareLinks.tokenEnc), isNull(shareLinks.revokedAt)))
    .returning({ id: shareLinks.id });
}

/** Turns the current link off and makes a fresh one: the old link stops working. */
export async function newClientLink(tx: Tx, firmId: string, userId: string, clientId: string): Promise<ClientLink> {
  await turnOffAll(tx, firmId, clientId);
  const { from, to } = presetRange('this_month');
  const r = await createShareLink(tx, firmId, userId, { clientId, from, to, accountIds: [], mode: 'live', periodPreset: 'this_month', showProofs: true, allowPeriodChange: true, keepToken: true });
  return view(r.link);
}

export async function turnOffClientLink(tx: Tx, firmId: string, userId: string, clientId: string): Promise<ClientLink | null> {
  const off = await turnOffAll(tx, firmId, clientId);
  for (const o of off) await audit(tx, { firmId, actorUserId: userId, action: 'report.share_revoke', entity: 'share_link', entityId: o.id, meta: { clientId } });
  const l = await latest(tx, firmId, clientId);
  return l ? view(l) : null;
}
