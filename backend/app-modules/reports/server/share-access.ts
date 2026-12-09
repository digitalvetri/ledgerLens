import 'server-only';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { cookies } from 'next/headers';
import { and, appDb, eq, shareLinks, sql, withDbRetry, withFirm } from '@ledgerlens/db';
import { hashShareToken, isShareTokenShape, linkState } from '@ledgerlens/server';

export type ShareLink = typeof shareLinks.$inferSelect;
const cookieName = (linkId: string) => `ll_c_${linkId.slice(0, 8)}`;
const sign = (linkId: string, pinHash: string) => createHmac('sha256', process.env.ENCRYPTION_KEY ?? process.env.BETTER_AUTH_SECRET ?? 'dev').update(`${linkId}:${pinHash}`).digest('base64url');

/** Token → active link (or null). Never reveals whether a token existed, was revoked or expired. */
export async function resolveShare(token: string): Promise<ShareLink | null> {
  if (!isShareTokenShape(token)) return null;
  // Retried: a database restart leaves stale pooled connections whose first query fails with ECONNRESET.
  const rows = (await withDbRetry(() => appDb().execute(sql`select link_id, firm_id from ll_share_link_lookup(${hashShareToken(token)})`))) as unknown as { link_id: string; firm_id: string }[];
  const hit = rows[0];
  if (!hit) return null;
  const [l] = await withFirm(hit.firm_id, (tx) => tx.select().from(shareLinks).where(and(eq(shareLinks.firmId, hit.firm_id), eq(shareLinks.id, hit.link_id))));
  if (!l || linkState(l) !== 'active') return null;
  return l;
}

export async function pinPassed(l: ShareLink): Promise<boolean> {
  if (!l.pinHash) return true;
  const v = (await cookies()).get(cookieName(l.id))?.value;
  if (!v) return false;
  const want = Buffer.from(sign(l.id, l.pinHash));
  const got = Buffer.from(v);
  return want.length === got.length && timingSafeEqual(want, got);
}

export function pinCookie(l: ShareLink) {
  return { name: cookieName(l.id), value: sign(l.id, l.pinHash!), httpOnly: true, sameSite: 'strict' as const, secure: process.env.NODE_ENV === 'production', path: `/c/`, maxAge: 12 * 3600 };
}

export async function recordView(l: ShareLink) {
  await withFirm(l.firmId, (tx) => tx.update(shareLinks).set({ viewCount: sql`${shareLinks.viewCount} + 1`, lastViewedAt: new Date() }).where(eq(shareLinks.id, l.id)));
}
