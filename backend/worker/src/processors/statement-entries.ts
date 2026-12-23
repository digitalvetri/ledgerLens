/**
 * Bank lines with no proof → Ledger entries, so every bank movement is seen. Runs after each matching pass:
 *   - a line no WhatsApp proof / entry matched gets one entry (source 'statement') on its bank account. It waits there:
 *     a statement only checks, so Books makes no voucher for it (charges and interest too) until it is explained — by
 *     the invoice it pays, a document, the client's answer, or a person (see explainedIn in data-entry autoBooks).
 *   - when a proof later matches that line, the statement entry steps aside (kept as rejected, for the audit trail)
 *     and the proof's entry carries the line. One entry per bank line, never two.
 * Lines a person marked as an own-account transfer are left out (the other bank's statement shows the same money).
 * A line matched to an invoice (a sales / purchase bill is its proof) still moved money: it gets an entry too, named
 * after the invoice's party, so Books has the invoice (Sales / Purchase) and its Receipt / Payment settling the party.
 */
import { and, bankLines, bankStatements, eq, inArray, isNotNull, notInArray, or, sql, transactions, type Tx } from '@ledgerlens/db';
import { insertEntry, STATEMENT_ACTOR } from '@ledgerlens/server';
import { cashTransferKind } from '@ledgerlens/core/line-rules';

const OPENINGS_MODULE = '@ledgerlens/modules/data-entry/server/autoOpenings';
/** An unexplained payment of exactly an opening liability's amount: a question for a person, never a decision. */
async function openingQuestion(firmId: string, clientId: string, amountPaise: number): Promise<string | null> {
  const mod = (await import(OPENINGS_MODULE)) as { openingLiabilitiesOf(f: string, c: string, a: number): Promise<string[]> };
  const names = await mod.openingLiabilitiesOf(firmId, clientId, amountPaise).catch(() => [] as string[]);
  return names.length
    ? `Same amount as the opening ${names.join(' / ')} (₹${(amountPaise / 100).toFixed(2)}): if this payment clears it, say so — no voucher is made until then`
    : null;
}
export { STATEMENT_ACTOR };

/** Lines a person marked "no proof needed" under these reasons still moved money; the reason names the ledger. */
const REASON_WORDS: Record<string, string> = { bank_charge: 'Bank charges', sms_charge: 'SMS charges', gst_on_charges: 'GST on charges', interest: 'Interest' };

export async function syncStatementEntries(tx: Tx, firmId: string, clientId: string): Promise<{ created: number; replaced: number }> {
  const lines = await tx
    .select({ id: bankLines.id, bankAccountId: bankLines.bankAccountId, postedAt: bankLines.postedAt, narration: bankLines.narration, debitPaise: bankLines.debitPaise, creditPaise: bankLines.creditPaise, extractedUtr: bankLines.extractedUtr, refNo: bankLines.refNo, matchState: bankLines.matchState, ignoreReason: bankLines.ignoreReason, invoiceParty: sql<string | null>`(select i.party_name from transactions i where i.id = ${bankLines.transactionId} and i.bill_kind is not null)` })
    .from(bankLines)
    .innerJoin(bankStatements, eq(bankStatements.id, bankLines.statementId))
    .where(
      and(
        eq(bankLines.firmId, firmId),
        eq(bankStatements.clientId, clientId),
        eq(bankStatements.parseStatus, 'parsed'),
        isNotNull(bankLines.bankAccountId),
        // no payment entry: unmatched, ignored as needing no proof (but not an own-account transfer), or matched to an invoice
        or(
          eq(bankLines.matchState, 'unmatched'),
          and(eq(bankLines.matchState, 'ignored'), sql`coalesce(${bankLines.ignoreReason}, '') <> 'own_transfer'`),
          and(eq(bankLines.matchState, 'matched'), sql`exists (select 1 from transactions i where i.id = ${bankLines.transactionId} and i.bill_kind in ('sale', 'purchase', 'sale_return', 'purchase_return'))`),
        ),
      ),
    );
  const wanted = new Map(lines.filter((l) => l.debitPaise > 0 || l.creditPaise > 0).map((l) => [l.id, l]));

  const existing = await tx
    .select({ id: transactions.id, bankLineId: transactions.bankLineId })
    .from(transactions)
    .where(and(eq(transactions.firmId, firmId), eq(transactions.clientId, clientId), eq(transactions.source, 'statement'), notInArray(transactions.reviewState, ['rejected', 'duplicate'])));
  const have = new Set(existing.map((e) => e.bankLineId).filter((x): x is string => !!x));

  // A proof now covers the line (or the line is gone / marked own transfer): the statement entry steps aside.
  const stale = existing.filter((e) => !e.bankLineId || !wanted.has(e.bankLineId)).map((e) => e.id);
  if (stale.length)
    await tx
      .update(transactions)
      .set({ reviewState: 'rejected', remarks: 'Replaced: a proof now covers this bank line', reviewedBy: STATEMENT_ACTOR, reviewedAt: new Date() })
      .where(inArray(transactions.id, stale));

  // A line matched to an invoice after its entry was made: that entry now settles the invoice's party.
  for (const l of wanted.values())
    if (have.has(l.id) && l.matchState === 'matched' && l.invoiceParty)
      await tx.update(transactions).set({ partyName: l.invoiceParty, updatedAt: new Date() })
        .where(and(eq(transactions.firmId, firmId), eq(transactions.bankLineId, l.id), eq(transactions.source, 'statement'), sql`coalesce(${transactions.partyName}, '') = ''`));

  let created = 0;
  for (const l of wanted.values()) {
    if (have.has(l.id)) continue;
    const out = l.debitPaise > 0;
    const reasonWord = l.ignoreReason ? REASON_WORDS[l.ignoreReason] : undefined;
    const unexplained = out && l.matchState !== 'matched' && !l.ignoreReason && !cashTransferKind({ narration: l.narration ?? '', debitPaise: l.debitPaise, creditPaise: l.creditPaise });
    const question = unexplained ? await openingQuestion(firmId, clientId, l.debitPaise) : null;
    await insertEntry(
      tx,
      {
        firmId,
        clientId,
        clientGroupId: null,
        captureId: null,
        source: 'statement',
        reviewState: 'auto_approved',
        amountPaise: out ? l.debitPaise : l.creditPaise,
        txnAt: l.postedAt,
        txnStatus: 'success',
        direction: out ? 'outflow' : 'inflow',
        payMode: 'unknown',
        accountId: l.bankAccountId,
        accountSource: 'manual', // the bank line is the truth
        partyName: l.matchState === 'matched' ? l.invoiceParty : null, // pays / receives an invoice: settles that party
        narration: [reasonWord, l.narration].filter(Boolean).join(': '),
        ...(question ? { remarks: question } : {}),
        // the UTR stays in the narration only: a WhatsApp proof with the same UTR must not be taken as its duplicate
        reconState: 'matched',
        bankLineId: l.id,
        reconConfidence: 'statement',
        fieldConfidence: { amount: 1, txn_datetime: 1 },
        valueSources: { amount: 'statement', date: 'statement' },
      },
      null,
    );
    created++;
  }
  return { created, replaced: stale.length };
}
