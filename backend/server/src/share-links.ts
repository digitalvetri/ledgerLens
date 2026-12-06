/**
 * Client report links (§8): raw tokens are shown once and never stored — only sha256(token). PINs are argon2-hashed
 * by the caller. Live links recompute from current data; snapshot links serve the frozen payload.
 */
import { createHash, randomBytes } from 'node:crypto';
import { isIsoDate, presetRange, type PeriodPreset } from '@ledgerlens/core';
import { and, eq, reportSnapshots, shareLinks, type Tx } from '@ledgerlens/db';
import { buildClientReport, type ClientReportPayload } from './tally-data';

export const newShareToken = () => randomBytes(32).toString('base64url');
export const hashShareToken = (token: string) => createHash('sha256').update(token, 'utf8').digest('hex');
export const isShareTokenShape = (t: string) => /^[A-Za-z0-9_-]{43}$/.test(t);

type Link = typeof shareLinks.$inferSelect;

export type LinkState = 'active' | 'revoked' | 'expired';
export const linkState = (l: Pick<Link, 'revokedAt' | 'expiresAt'>, now = new Date()): LinkState => (l.revokedAt ? 'revoked' : l.expiresAt && l.expiresAt <= now ? 'expired' : 'active');

/** The period a live link shows now (preset links roll forward: "this month" stays this month). */
export function liveScope(l: Pick<Link, 'periodPreset' | 'periodFrom' | 'periodTo'>, override?: { from?: string | null; to?: string | null }, now = new Date()) {
  if (override && isIsoDate(override.from) && isIsoDate(override.to) && override.from <= override.to) return { from: override.from, to: override.to };
  if (l.periodPreset && l.periodPreset !== 'custom') return presetRange(l.periodPreset as Exclude<PeriodPreset, 'custom'>, now);
  return { from: l.periodFrom!, to: l.periodTo! };
}

/** Payload for a link: the frozen snapshot, or a fresh live computation. */
export async function linkPayload(tx: Tx, l: Link, override?: { from?: string | null; to?: string | null }): Promise<{ payload: ClientReportPayload; mode: 'live' | 'snapshot'; version: number | null; generatedAt: Date }> {
  if (l.mode === 'snapshot') {
    const [s] = await tx.select().from(reportSnapshots).where(and(eq(reportSnapshots.firmId, l.firmId), eq(reportSnapshots.id, l.snapshotId!)));
    if (!s) throw new Error('snapshot missing');
    return { payload: s.payload as unknown as ClientReportPayload, mode: 'snapshot', version: s.version, generatedAt: s.createdAt };
  }
  const scope = liveScope(l, l.allowPeriodChange ? override : undefined);
  const payload = await buildClientReport(tx, l.firmId, { clientId: l.clientId, from: scope.from, to: scope.to, accountIds: l.accountIds });
  return { payload, mode: 'live', version: null, generatedAt: new Date() };
}

/** Freezes the current report as the next version for this client + period + banks. */
export async function createSnapshot(tx: Tx, p: { firmId: string; clientId: string; from: string; to: string; accountIds: string[]; createdBy: string | null }) {
  const accountIds = [...p.accountIds].sort();
  const payload = await buildClientReport(tx, p.firmId, { clientId: p.clientId, from: p.from, to: p.to, accountIds });
  const prev = await tx
    .select({ version: reportSnapshots.version, ids: reportSnapshots.accountIds })
    .from(reportSnapshots)
    .where(and(eq(reportSnapshots.firmId, p.firmId), eq(reportSnapshots.clientId, p.clientId), eq(reportSnapshots.periodFrom, p.from), eq(reportSnapshots.periodTo, p.to)));
  const same = prev.filter((x) => [...x.ids].sort().join(',') === accountIds.join(','));
  const version = Math.max(0, ...same.map((x) => x.version)) + 1;
  const [s] = await tx
    .insert(reportSnapshots)
    .values({ firmId: p.firmId, clientId: p.clientId, periodFrom: p.from, periodTo: p.to, accountIds, version, payload: payload as unknown as Record<string, unknown>, createdBy: p.createdBy })
    .returning();
  return s!;
}
