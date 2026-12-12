import 'server-only';
import { and, asc, clients, desc, eq, isNull, sql, transactions } from '@ledgerlens/db';
import type { FirmContext } from '../../shared/server/context';
import { baseTxnQuery, toDTO } from '../../ledger/server/transactions';
import { heldForFix, inReviewQueue } from './review-filter';

/** `show=held` lists the entries held off the books for a fix instead of the Review queue. Both counts come back for the tabs.
 * Review queue (newest first unless `sort=old`, ≤ 500), optionally for one client or one validation flag, plus the client list for the filter. */
export async function loadReviewQueue(c: FirmContext, f: { show?: string; client?: string; flag?: string; sort?: string }) {
  return c.db(async (tx) => {
    const where = and(
      eq(transactions.firmId, c.firmId),
      f.show === 'held' ? heldForFix() : inReviewQueue(),
      f.client && /^[0-9a-f-]{36}$/.test(f.client) ? eq(transactions.clientId, f.client) : undefined,
      f.flag ? sql`${f.flag} = any(${transactions.validationFlags})` : undefined,
    );
    const rows = await baseTxnQuery(tx).where(where).orderBy(f.sort === 'old' ? asc(transactions.createdAt) : desc(transactions.createdAt)).limit(500);
    const cl = await tx.select({ id: clients.id, name: clients.name }).from(clients).where(and(eq(clients.firmId, c.firmId), isNull(clients.archivedAt))).orderBy(asc(clients.name));
    const [n] = await tx
      .select({ review: sql<number>`count(*) filter (where ${inReviewQueue()})::int`, held: sql<number>`count(*) filter (where ${heldForFix()})::int` })
      .from(transactions)
      .where(eq(transactions.firmId, c.firmId));
    return { items: rows.map(toDTO), cl, counts: n! };
  });
}
