import 'server-only';
import { explainedIn } from '@ledgerlens/server/bank-line-explained';
import { and, clientGroups, clients, eq, inArray, sql, type Tx } from '@ledgerlens/db';
import { audit } from '@ledgerlens/server';
import { notHeldElsewhere } from '../../review/server/review-filter';

export interface ClientRow {
  id: string;
  name: string;
  code: string | null;
  gstin: string | null;
  groups: number;
  captures: number;
  review: number;
  txns: number;
  last_capture: Date | null;
  created_at: Date;
}

export async function loadClients(tx: Tx, firmId: string, start: Date, end: Date) {
  return (await tx.execute(sql`
    select c.id, c.name, c.code, c.gstin, c.created_at,
      (select count(*)::int from client_groups g where g.client_id = c.id) as groups,
      (select count(*)::int from captures k where k.client_id = c.id and k.created_at >= ${start.toISOString()}::timestamptz and k.created_at < ${end.toISOString()}::timestamptz and k.status <> 'not_payment') as captures,
      (select count(*)::int from transactions t where t.client_id = c.id and t.review_state = 'needs_review' and ${notHeldElsewhere('t')}) as review,
      (select count(*)::int from transactions t where t.client_id = c.id and ${explainedIn('t')}) as txns,
      (select max(k.created_at) from captures k where k.client_id = c.id) as last_capture
    from clients c where c.firm_id = ${firmId} and c.archived_at is null order by c.name`)) as unknown as ClientRow[];
}

/** Two clients are duplicates when their names match ignoring case and extra spaces. */
export const clientNameKey = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * Same-name client sets, each ordered so the copy to KEEP comes first: the one with the most WhatsApp groups, then
 * the most ledger entries, then the oldest.
 */
export function duplicateSets<T extends Pick<ClientRow, 'name' | 'groups' | 'txns' | 'created_at'>>(rows: T[]): T[][] {
  const by = new Map<string, T[]>();
  for (const r of rows) by.set(clientNameKey(r.name), [...(by.get(clientNameKey(r.name)) ?? []), r]);
  return [...by.values()]
    .filter((s) => s.length > 1)
    .map((s) => [...s].sort((a, b) => b.groups - a.groups || b.txns - a.txns || new Date(a.created_at).getTime() - new Date(b.created_at).getTime()))
    .sort((a, b) => a[0]!.name.localeCompare(b[0]!.name));
}

const SUFFIX = new Set(['pvt', 'private', 'ltd', 'limited', 'llp', 'co', 'company', 'and', 'the', 'ms', 'm/s', 'inc', 'corp', 'corporation']);
/** Loose name key for "possible duplicates": ignores case, punctuation, business suffixes (Pvt Ltd, & Co, LLP…) and plurals. */
export function looseNameKey(name: string): string {
  const words = name
    .toLowerCase()
    .replace(/\bm\/s\b/g, ' ')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w && !SUFFIX.has(w))
    .map((w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w));
  return words.join(' ');
}

export interface PossibleSet<T> { reason: 'gstin' | 'similar_name'; label: string; rows: T[] }

/**
 * Clients that may be the same business but are not exact same-name copies: the same GSTIN, or names that match once
 * suffixes, punctuation and plurals are ignored. Listed for a person to check; never removed automatically.
 */
export function possibleDuplicateSets<T extends Pick<ClientRow, 'id' | 'name' | 'gstin' | 'groups' | 'txns' | 'created_at'>>(rows: T[]): PossibleSet<T>[] {
  const exact = new Set(duplicateSets(rows).map((s) => s.map((r) => r.id).sort().join()));
  const seen = new Set<string>();
  const out: PossibleSet<T>[] = [];
  const add = (reason: PossibleSet<T>['reason'], label: string, set: T[]) => {
    const ids = [...new Set(set.map((r) => r.id))].sort();
    if (ids.length < 2) return;
    // Skip a set that is just an exact same-name set (already listed) or that an earlier rule already found.
    const distinctNames = new Set(set.map((r) => clientNameKey(r.name)));
    const key = ids.join();
    if (exact.has(key) || seen.has(key) || distinctNames.size < 2) return;
    seen.add(key);
    out.push({ reason, label, rows: [...set].sort((a, b) => b.groups - a.groups || b.txns - a.txns || new Date(a.created_at).getTime() - new Date(b.created_at).getTime()) });
  };
  const group = (keyOf: (r: T) => string) => {
    const by = new Map<string, T[]>();
    for (const r of rows) {
      const k = keyOf(r);
      if (k) by.set(k, [...(by.get(k) ?? []), r]);
    }
    return by;
  };
  for (const [g, set] of group((r) => (r.gstin ?? '').trim().toUpperCase())) add('gstin', `Same GSTIN ${g}`, set);
  for (const [, set] of group((r) => looseNameKey(r.name))) add('similar_name', 'Similar names', set);
  return out.sort((a, b) => a.rows[0]!.name.localeCompare(b.rows[0]!.name));
}

/**
 * Removes duplicate clients: in every same-name set the first copy (see duplicateSets) is kept; every other copy is
 * archived and its WhatsApp groups are unmapped with capture turned off, so they are no longer read. Their past ledger
 * entries stay on the archived copy for the audit trail.
 */
export async function removeDuplicateClients(tx: Tx, firmId: string, actorUserId: string) {
  const rows = await loadClients(tx, firmId, new Date(0), new Date());
  const removed: { id: string; name: string; keptId: string; groupsUnmapped: number }[] = [];
  for (const [keep, ...extras] of duplicateSets(rows)) {
    for (const x of extras) removed.push({ id: x.id, name: x.name, keptId: keep!.id, groupsUnmapped: x.groups });
  }
  if (!removed.length) return { removed };
  const ids = removed.map((r) => r.id);
  const now = new Date();
  await tx.update(clients).set({ archivedAt: now }).where(and(eq(clients.firmId, firmId), inArray(clients.id, ids)));
  await tx.update(clientGroups).set({ clientId: null, captureEnabled: false }).where(and(eq(clientGroups.firmId, firmId), inArray(clientGroups.clientId, ids)));
  for (const r of removed) {
    await audit(tx, { firmId, actorUserId, action: 'client.remove_duplicate', entity: 'client', entityId: r.id, meta: { name: r.name, keptId: r.keptId, groupsUnmapped: r.groupsUnmapped } });
  }
  return { removed };
}

export interface RemovedClientRow {
  id: string;
  name: string;
  archived_at: Date;
  txns: number;
  /** Set when the client was removed as a duplicate: the copy that was kept. */
  kept_name: string | null;
}

/** Removed (archived) clients, newest first, with the kept copy's name when removed as a duplicate. */
export async function loadRemovedClients(tx: Tx, firmId: string) {
  return (await tx.execute(sql`
    select c.id, c.name, c.archived_at,
      (select count(*)::int from transactions t where t.client_id = c.id and ${explainedIn('t')}) as txns,
      (select k.name from audit_log a join clients k on k.id::text = a.meta->>'keptId'
        where a.firm_id = c.firm_id and a.entity = 'client' and a.entity_id = c.id::text and a.action = 'client.remove_duplicate'
        order by a.created_at desc limit 1) as kept_name
    from clients c where c.firm_id = ${firmId} and c.archived_at is not null order by c.archived_at desc, c.name`)) as unknown as RemovedClientRow[];
}
