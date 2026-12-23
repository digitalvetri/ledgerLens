import 'server-only';
import { and, asc, bankLines, bankStatements, clients, count, desc, eq, gte, inArray, isNull, lt, or, transactions, waConnections } from '@ledgerlens/db';
import { presetRange, rangeInstants } from '@ledgerlens/core/periods';
import type { FirmContext } from './context';
import { usageFor } from '../../settings/server/usage';
import { heldForFix, inReviewQueue } from '../../review/server/review-filter';

/** Counts (Review = to review + held), banners and notifications shown in the app shell on every signed-in page. */
export async function loadAppShell(c: FirmContext) {
  const data = await c.db(async (tx) => {
    const [rc] = await tx.select({ n: count() }).from(transactions).where(and(eq(transactions.firmId, c.firmId), or(inReviewQueue(), heldForFix())));
    // Held entries reach no report until someone fixes them, so the bell names them per client.
    const held = await tx.select({ clientId: transactions.clientId, client: clients.name, n: count() }).from(transactions).leftJoin(clients, eq(clients.id, transactions.clientId))
      .where(and(eq(transactions.firmId, c.firmId), heldForFix())).groupBy(transactions.clientId, clients.name).orderBy(desc(count()), asc(clients.name));
    const conns = await tx.select({ status: waConnections.status }).from(waConnections).where(eq(waConnections.firmId, c.firmId));
    const usage = await usageFor(tx, c.firmId);
    const [st] = await tx
      .select({ n: count() })
      .from(bankStatements)
      .where(and(eq(bankStatements.firmId, c.firmId), inArray(bankStatements.parseStatus, ['needs_mapping', 'needs_account', 'needs_password', 'awaiting_key', 'failed'])));
    const m = presetRange('this_month');
    const { start, end } = rangeInstants(m.from, m.to);
    // Notifications: per client, bank lines this month with no proof (Tally → "Missing proof").
    const missing = await tx
      .select({ clientId: clients.id, client: clients.name, n: count() })
      .from(bankLines)
      .innerJoin(bankStatements, eq(bankStatements.id, bankLines.statementId))
      .innerJoin(clients, eq(clients.id, bankStatements.clientId))
      .where(and(eq(bankLines.firmId, c.firmId), eq(bankLines.matchState, 'unmatched'), isNull(clients.archivedAt), gte(bankLines.postedAt, start), lt(bankLines.postedAt, end)))
      .groupBy(clients.id, clients.name)
      .orderBy(desc(count()), asc(clients.name));
    const heldAlerts = held.map((r) => ({
      id: `held-${r.clientId ?? 'none'}`,
      title: r.client ?? 'No client yet',
      body: `${r.n} ${r.n === 1 ? 'entry is' : 'entries are'} held and ${r.n === 1 ? 'needs' : 'need'} a fix`,
      href: `/review?show=held${r.clientId ? `&client=${r.clientId}` : ''}`,
    }));
    const notifications = [...heldAlerts, ...missing.map((r) => ({
      id: `missing-${r.clientId}`,
      title: r.client,
      body: `${r.n} bank transaction${r.n === 1 ? '' : 's'} this month ${r.n === 1 ? 'has' : 'have'} no proof`,
      href: `/recon?client=${r.clientId}&from=${m.from}&to=${m.to}`,
    }))];
    return { review: rc?.n ?? 0, conns, usage, badges: { statements: st?.n ?? 0 }, notifications };
  });
  const wa = data.conns.length === 0 ? 'not_connected' : data.conns.some((x) => x.status === 'banned') ? 'banned' : data.conns.some((x) => x.status === 'disconnected') ? 'disconnected' : 'none';
  return { review: data.review, usage: data.usage, badges: data.badges, notifications: data.notifications, wa } as const;
}
