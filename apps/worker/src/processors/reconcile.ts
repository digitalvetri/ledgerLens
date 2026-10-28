import { matchTransactions } from '@ledgerlens/core';
import { and, bankLines, bankStatements, eq, gte, inArray, lt, ne, notInArray, transactions, withFirm } from '@ledgerlens/db';
import { audit, logger, publish } from '@ledgerlens/server';

/**
 * 3-pass matcher (§10) for one client's statement period. Manual matches and ignored lines are preserved;
 * everything else is recomputed, so re-running is idempotent.
 */
export async function reconcile(firmId: string, p: { clientId: string; statementId?: string }) {
  const res = await withFirm(firmId, async (tx) => {
    const stmts = await tx
      .select()
      .from(bankStatements)
      .where(and(eq(bankStatements.firmId, firmId), eq(bankStatements.clientId, p.clientId), p.statementId ? eq(bankStatements.id, p.statementId) : undefined));
    if (!stmts.length) return null;
    const start = new Date(Math.min(...stmts.map((s) => (s.periodStart ?? s.createdAt).getTime())) - 86_400_000);
    const end = new Date(Math.max(...stmts.map((s) => (s.periodEnd ?? s.createdAt).getTime())) + 2 * 86_400_000);
    const stmtIds = stmts.map((s) => s.id);

    const lines = await tx.select().from(bankLines).where(and(inArray(bankLines.statementId, stmtIds), ne(bankLines.matchState, 'ignored')));
    const manualLineIds = new Set<string>();
    const txns = await tx
      .select()
      .from(transactions)
      .where(
        and(
          eq(transactions.firmId, firmId),
          eq(transactions.clientId, p.clientId),
          gte(transactions.txnAt, start),
          lt(transactions.txnAt, end),
          notInArray(transactions.reviewState, ['rejected', 'duplicate']),
        ),
      );
    for (const t of txns) if (t.reconState === 'manually_matched' && t.bankLineId) manualLineIds.add(t.bankLineId);

    const autoTxns = txns.filter((t) => t.reconState !== 'manually_matched' && t.amountPaise != null);
    const autoLines = lines.filter((l) => !manualLineIds.has(l.id));
    const r = matchTransactions(
      autoTxns.map((t) => ({ id: t.id, utr: t.utr, amountPaise: t.amountPaise!, txnAt: t.txnAt, direction: t.direction })),
      autoLines.map((l) => ({ id: l.id, extractedUtr: l.extractedUtr, refNo: l.refNo, postedAt: l.postedAt, debitPaise: l.debitPaise, creditPaise: l.creditPaise })),
    );

    // reset auto state, then apply
    if (autoLines.length) await tx.update(bankLines).set({ matchState: 'unmatched', transactionId: null }).where(inArray(bankLines.id, autoLines.map((l) => l.id)));
    for (const m of r.matches) {
      await tx
        .update(transactions)
        .set({ reconState: 'matched', bankLineId: m.bankLineId, reconConfidence: m.method === 'utr' ? 'high' : 'medium' })
        .where(eq(transactions.id, m.transactionId));
      await tx.update(bankLines).set({ matchState: 'matched', transactionId: m.transactionId }).where(eq(bankLines.id, m.bankLineId));
    }
    if (r.txnUnmatched.length)
      await tx.update(transactions).set({ reconState: 'unmatched', bankLineId: null, reconConfidence: null }).where(inArray(transactions.id, r.txnUnmatched));
    await tx.update(bankStatements).set({ status: 'reconciled' }).where(inArray(bankStatements.id, stmtIds));
    const summary = {
      matchedUtr: r.matches.filter((m) => m.method === 'utr').length,
      matchedAmountDate: r.matches.filter((m) => m.method === 'amount_date').length,
      screenshotNotInBank: r.txnUnmatched.length,
      bankWithoutScreenshot: r.linesUnmatched.length,
      manual: manualLineIds.size,
    };
    await audit(tx, { firmId, action: 'recon.run', entity: 'client', entityId: p.clientId, meta: summary });
    return { summary, stmtIds };
  });
  if (!res) return { skipped: 'no statements' };
  for (const id of res.stmtIds) await publish(firmId, { type: 'recon', statementId: id, status: 'reconciled' });
  logger.info({ firmId, clientId: p.clientId, ...res.summary }, 'reconciled');
  return res.summary;
}
