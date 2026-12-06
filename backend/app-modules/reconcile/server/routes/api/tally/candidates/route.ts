import { and, bankLines, eq, gte, lte, notInArray, transactions } from '@ledgerlens/db';
import { apiFirm, HttpError, route } from '../../../../../../shared/server/context';

const DAY = 86_400_000;

/** Manual match: entries of the same client with the same amount within ±3 days of the bank line. */
export const GET = route(async (req: Request) => {
  const c = await apiFirm('read');
  const lineId = new URL(req.url).searchParams.get('lineId') ?? '';
  const clientId = new URL(req.url).searchParams.get('clientId') ?? '';
  if (!/^[0-9a-f-]{36}$/.test(lineId) || !/^[0-9a-f-]{36}$/.test(clientId)) throw new HttpError(400, 'lineId and clientId required');
  return Response.json(
    await c.db(async (tx) => {
      const [l] = await tx.select().from(bankLines).where(and(eq(bankLines.firmId, c.firmId), eq(bankLines.id, lineId)));
      if (!l) throw new HttpError(404, 'bank line not found');
      const amount = l.debitPaise || l.creditPaise;
      const rows = await tx
        .select({ id: transactions.id, shortId: transactions.shortId, amountPaise: transactions.amountPaise, txnAt: transactions.txnAt, partyName: transactions.partyName, payeeName: transactions.payeeName, payerName: transactions.payerName, utr: transactions.utr, direction: transactions.direction, reconState: transactions.reconState, source: transactions.source, captureId: transactions.captureId })
        .from(transactions)
        .where(
          and(
            eq(transactions.firmId, c.firmId),
            eq(transactions.clientId, clientId),
            eq(transactions.amountPaise, amount),
            gte(transactions.txnAt, new Date(l.postedAt.getTime() - 3 * DAY)),
            lte(transactions.txnAt, new Date(l.postedAt.getTime() + 4 * DAY)),
            notInArray(transactions.reviewState, ['rejected', 'duplicate']),
          ),
        )
        .limit(20);
      return { candidates: rows.map((r) => ({ ...r, partyName: r.partyName ?? r.payeeName ?? r.payerName, txnAt: r.txnAt?.toISOString() ?? null })) };
    }),
  );
});
