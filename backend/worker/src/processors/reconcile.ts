import { INVOICE_WINDOW_DAYS, matchTransactions } from '@ledgerlens/core';
import { and, bankAccounts, bankLines, bankStatements, eq, gte, inArray, lt, ne, notInArray, or, sql, transactions, withFirm } from '@ledgerlens/db';
import { audit, checkBankAmounts, enqueue, lockClient, logger, retireStatementEntry, publish, scheduleBooksSync, settleSamePayment } from '@ledgerlens/server';
import { takeBankDirection } from './bank-direction';
import { syncStatementEntries } from './statement-entries';

const DAY = 86_400_000;

export interface ReconcileScope {
  clientId: string;
  statementId?: string;
  /** YYYY-MM-DD (IST), inclusive. When absent the period of the client's statements is used. */
  from?: string;
  to?: string;
  /** Bank accounts to tally; empty / absent = all of the client's bank accounts. */
  accountIds?: string[];
}

const istStart = (d: string) => new Date(`${d}T00:00:00+05:30`);

/**
 * 3-pass matcher (§10, generalised in §7.2) for one client, any period, all banks or chosen banks.
 * Manual matches and ignored lines are preserved; everything else in scope is recomputed, so re-running is
 * idempotent. Cash entries never take part. Entries already matched to a line outside the scope (another bank,
 * another period) are left alone. A match sets the entry's "paid via" account (the bank is the truth) unless a
 * person set it by hand.
 */
const INVOICE_KINDS = ['sale', 'purchase', 'sale_return', 'purchase_return'];

export async function reconcile(firmId: string, p: ReconcileScope) {
  const res = await withFirm(firmId, async (tx) => {
    // One matching pass per client at a time (a statement upload and a review change can start two): a bank line is
    // never paired twice, and the statement entries made after it see the finished matches.
    await lockClient(tx, p.clientId);
    const stmts = await tx
      .select()
      .from(bankStatements)
      .where(
        and(
          eq(bankStatements.firmId, firmId),
          eq(bankStatements.clientId, p.clientId),
          eq(bankStatements.parseStatus, 'parsed'),
          p.statementId ? eq(bankStatements.id, p.statementId) : undefined,
          p.accountIds?.length ? inArray(bankStatements.bankAccountId, p.accountIds) : undefined,
        ),
      );
    if (!stmts.length) return null;
    await takeBankDirection(tx, firmId, p.clientId);
    const start = p.from ? istStart(p.from) : new Date(Math.min(...stmts.map((s) => (s.periodStart ?? s.createdAt).getTime())));
    const end = p.to ? new Date(istStart(p.to).getTime() + DAY) : new Date(Math.max(...stmts.map((s) => (s.periodEnd ?? s.createdAt).getTime())) + DAY);
    const stmtIds = stmts.map((s) => s.id);

    const accounts = await tx.select({ id: bankAccounts.id, kind: bankAccounts.kind }).from(bankAccounts).where(and(eq(bankAccounts.firmId, firmId), eq(bankAccounts.clientId, p.clientId)));
    const cashIds = new Set(accounts.filter((a) => a.kind === 'cash').map((a) => a.id));
    const chosen = p.accountIds?.length ? new Set(p.accountIds) : null;

    const lines = await tx
      .select()
      .from(bankLines)
      .where(
        and(
          inArray(bankLines.statementId, stmtIds),
          ne(bankLines.matchState, 'ignored'),
          p.from || p.to ? and(gte(bankLines.postedAt, start), lt(bankLines.postedAt, end)) : undefined,
        ),
      );
    const lineIds = new Set(lines.map((l) => l.id));

    // Book side: ±3 days margin (card settlement lag is ±2) so edge-of-period payments can still pair.
    const txns = await tx
      .select()
      .from(transactions)
      .where(
        and(
          eq(transactions.firmId, firmId),
          eq(transactions.clientId, p.clientId),
          // a cheque the client gave may be presented weeks later
          or(gte(transactions.txnAt, new Date(start.getTime() - 3 * DAY)), and(eq(transactions.payMode, 'cheque'), gte(transactions.txnAt, new Date(start.getTime() - 90 * DAY))),
            // an invoice may be paid weeks later
            and(inArray(transactions.billKind, ['sale', 'purchase']), gte(transactions.txnAt, new Date(start.getTime() - INVOICE_WINDOW_DAYS * DAY)))),
          lt(transactions.txnAt, new Date(end.getTime() + 3 * DAY)),
          notInArray(transactions.reviewState, ['rejected', 'duplicate']),
          ne(transactions.payMode, 'cash'),
          sql`coalesce(${transactions.billKind}, '') <> 'journal'`, // moved no money: never on a statement
        ),
      );
    const manualLineIds = new Set<string>();
    for (const t of txns) if (t.reconState === 'manually_matched' && t.bankLineId) manualLineIds.add(t.bankLineId);

    const inScope = (t: (typeof txns)[number]) =>
      t.amountPaise != null &&
      t.source !== 'statement' && // made from a bank line: never matched again, it steps aside when a proof comes
      t.reconState !== 'manually_matched' &&
      !(t.accountId && cashIds.has(t.accountId)) &&
      (!t.accountId || !chosen || chosen.has(t.accountId) || t.accountSource !== 'manual') &&
      !(t.reconState === 'matched' && t.bankLineId && !lineIds.has(t.bankLineId));
    const autoTxns = txns.filter(inScope);
    const autoLines = lines.filter((l) => !manualLineIds.has(l.id));
    const lineAccount = new Map(lines.map((l) => [l.id, l.bankAccountId]));
    const r = matchTransactions(
      autoTxns.map((t) => ({
        id: t.id,
        utr: t.utr,
        refNo: t.upiTxnId,
        amountPaise: t.amountPaise!,
        txnAt: t.txnAt,
        direction: t.direction,
        payMode: t.payMode,
        invoice: t.billKind === 'sale' || t.billKind === 'purchase',
        cardLast4: t.cardLast4,
        partyName: t.partyName ?? (t.direction === 'inflow' ? t.payerName : t.payeeName),
        chequeNo: t.payMode === 'cheque' ? ((t.extractionRaw as { chequeNo?: string } | null)?.chequeNo ?? null) : null,
        // An automatic account guess must not block a match on another bank; only a person's choice is binding.
        accountId: t.accountSource === 'manual' ? t.accountId : null,
      })),
      autoLines.map((l) => ({ id: l.id, extractedUtr: l.extractedUtr, refNo: l.refNo, postedAt: l.postedAt, debitPaise: l.debitPaise, creditPaise: l.creditPaise, narration: l.narration, accountId: l.bankAccountId })),
    );

    // reset auto state in scope, then apply
    if (autoLines.length) await tx.update(bankLines).set({ matchState: 'unmatched', transactionId: null }).where(inArray(bankLines.id, autoLines.map((l) => l.id)));
    // Entries let go of their old lines first, so no line is ever held by two entries at once (txn_bank_line_uq).
    const autoLineIds = new Set(autoLines.map((l) => l.id));
    const freeing = autoTxns.filter((t) => t.bankLineId && autoLineIds.has(t.bankLineId)).map((t) => t.id);
    if (freeing.length) await tx.update(transactions).set({ bankLineId: null }).where(inArray(transactions.id, freeing));
    const kindOf = new Map(autoTxns.map((t) => [t.id, t.billKind ?? '']));
    let retired = 0;
    for (const m of r.matches) {
      // A payment proof takes the line: the line's own statement entry steps aside (an invoice is paid by it, keeps it).
      if (!INVOICE_KINDS.includes(kindOf.get(m.transactionId) ?? '')) retired += await retireStatementEntry(tx, firmId, m.bankLineId, m.transactionId);
      const acct = lineAccount.get(m.bankLineId) ?? null;
      await tx
        .update(transactions)
        .set({
          reconState: 'matched',
          bankLineId: m.bankLineId,
          reconConfidence: m.method === 'utr' ? 'high' : 'medium',
          ...(acct ? { accountId: sql`case when ${transactions.accountSource} = 'manual' then ${transactions.accountId} else ${acct}::uuid end`, accountSource: sql`case when ${transactions.accountSource} = 'manual' then 'manual'::account_source else 'bank_match'::account_source end` } : {}),
        })
        .where(eq(transactions.id, m.transactionId));
      await tx.update(bankLines).set({ matchState: 'matched', transactionId: m.transactionId }).where(eq(bankLines.id, m.bankLineId));
    }
    if (r.txnUnmatched.length)
      await tx
        .update(transactions)
        .set({ reconState: 'unmatched', bankLineId: null, reconConfidence: null, accountSource: sql`case when ${transactions.accountSource} = 'bank_match' then 'auto'::account_source else ${transactions.accountSource} end` })
        .where(inArray(transactions.id, r.txnUnmatched));
    await tx.update(bankStatements).set({ status: 'reconciled' }).where(inArray(bankStatements.id, stmtIds));
    // Bank lines still without a proof become Ledger entries (and step aside once a proof covers them).
    const lineEntries = await syncStatementEntries(tx, firmId, p.clientId);
    // A proof now on its own bank line is no longer asked to be some other payment of the same amount.
    const settled = await settleSamePayment(tx, firmId, p.clientId);
    const amountsChecked = await checkBankAmounts(tx, firmId, p.clientId);
    const summary = {
      matchedUtr: r.matches.filter((m) => m.method === 'utr').length,
      matchedAmountDate: r.matches.filter((m) => m.method === 'amount_date').length,
      screenshotNotInBank: r.txnUnmatched.length,
      bankWithoutScreenshot: r.linesUnmatched.length,
      manual: manualLineIds.size,
      lineEntriesCreated: lineEntries.created,
      lineEntriesReplaced: lineEntries.replaced + retired,
      samePaymentSettled: settled,
      amountsChecked,
    };
    await audit(tx, { firmId, action: 'recon.run', entity: 'client', entityId: p.clientId, meta: { ...summary, from: p.from ?? null, to: p.to ?? null, accountIds: p.accountIds ?? [] } });
    return { summary, stmtIds };
  });
  if (!res) return { skipped: 'no statements' };
  if (res.summary.lineEntriesCreated || res.summary.lineEntriesReplaced) {
    await scheduleBooksSync(firmId, p.clientId, 'bank-lines');
    // The statement's lines are entries now: payment proofs / challans / EMIs that waited for them are matched again.
    await enqueue('document-recheck', { firmId, clientId: p.clientId }, { jobId: `docs-recheck-${p.clientId}-${Date.now()}` });
  }
  if (res.summary.samePaymentSettled || res.summary.amountsChecked) await scheduleBooksSync(firmId, p.clientId, 'same-payment');
  for (const id of res.stmtIds) await publish(firmId, { type: 'recon', statementId: id, status: 'reconciled' });
  await publish(firmId, { type: 'tally', clientId: p.clientId, missing: res.summary.bankWithoutScreenshot });
  logger.info({ firmId, clientId: p.clientId, ...res.summary }, 'reconciled');
  return res.summary;
}
