import 'server-only';
import { and, asc, bankAccounts, clients, desc, eq, isNull, reportSnapshots, shareLinks, user } from '@ledgerlens/db';
import { accountLabel, linkState } from '@ledgerlens/server';
import { rangeLabel } from '@ledgerlens/core/periods';
import type { FirmContext } from '../../shared/server/context';

/** §8.5 all client report links (one row per client: its latest link, plus older links that are still On) and the client list. */
export async function loadReportsPage(c: FirmContext) {
  const data = await c.db(async (tx) => {
    const rows = await tx
      .select({ l: shareLinks, client: clients.name, by: user.name, version: reportSnapshots.version })
      .from(shareLinks)
      .innerJoin(clients, eq(clients.id, shareLinks.clientId))
      .leftJoin(user, eq(user.id, shareLinks.createdBy))
      .leftJoin(reportSnapshots, eq(reportSnapshots.id, shareLinks.snapshotId))
      .where(eq(shareLinks.firmId, c.firmId))
      .orderBy(desc(shareLinks.createdAt))
      .limit(500);
    const accts = await tx.select().from(bankAccounts).where(and(eq(bankAccounts.firmId, c.firmId), eq(bankAccounts.kind, 'bank')));
    const cl = await tx.select({ id: clients.id, name: clients.name }).from(clients).where(and(eq(clients.firmId, c.firmId), isNull(clients.archivedAt))).orderBy(asc(clients.name));
    return { rows, accts, cl };
  });
  const label = new Map(data.accts.map((a) => [a.id, accountLabel(a)]));
  // One row per client: its latest link. Older links show only while they are still On (so nothing that still opens is hidden).
  const seen = new Set<string>();
  const rows = data.rows.filter(({ l }) => {
    const first = !seen.has(l.clientId);
    seen.add(l.clientId);
    return first || linkState(l) === 'active';
  });
  const links = rows.map(({ l, client, by, version }) => ({
    id: l.id,
    clientId: l.clientId,
    client,
    mode: l.mode,
    version,
    period: l.periodPreset && l.mode === 'live' ? `${l.periodPreset.replace(/_/g, ' ')} (rolling)` : l.periodFrom && l.periodTo ? rangeLabel(l.periodFrom, l.periodTo) : '—',
    banks: l.accountIds.length ? l.accountIds.map((id) => label.get(id) ?? '?').join(', ') : 'All banks',
    createdBy: by ?? '—',
    createdAt: l.createdAt.toISOString(),
    views: l.viewCount,
    lastViewedAt: l.lastViewedAt?.toISOString() ?? null,
    state: linkState(l),
    pin: !!l.pinHash,
    expiresAt: l.expiresAt?.toISOString() ?? null,
    hasPdf: !!l.pdfKey,
    shareable: !!l.tokenEnc,
  }));
  return { links, clients: data.cl };
}
