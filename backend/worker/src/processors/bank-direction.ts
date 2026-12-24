import { interpretCaption } from '@ledgerlens/core/caption';
import { and, bankLines, bankStatements, captures, eq, inArray, notInArray, sql, transactions, type Tx } from '@ledgerlens/db';
import { audit, logger } from '@ledgerlens/server';

const key = (s: string | null | undefined) => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

/**
 * The bank knows which way the money went. A payment photo read the wrong way round (or with its direction only
 * guessed) is put right by the bank line of the same payment number and the same amount: the bank's side is taken, and
 * the entry then matches that line. When the message itself says the opposite of the bank, nobody guesses: it goes to
 * Review. An entry a person has checked is never changed. Returns the entries put right.
 */
export async function takeBankDirection(tx: Tx, firmId: string, clientId: string): Promise<string[]> {
  const open = await tx.select({ t: transactions, caption: captures.caption }).from(transactions)
    .leftJoin(captures, eq(captures.id, transactions.captureId))
    .where(and(eq(transactions.firmId, firmId), eq(transactions.clientId, clientId), inArray(transactions.source, ['screenshot']), sql`${transactions.utr} is not null and ${transactions.reviewedBy} is null and ${transactions.billKind} is null and ${transactions.transferId} is null and ${transactions.bankLineId} is null`,
      notInArray(transactions.reviewState, ['rejected', 'duplicate'])));
  if (!open.length) return [];
  const lines = await tx.select({ id: bankLines.id, utr: bankLines.extractedUtr, debit: bankLines.debitPaise, credit: bankLines.creditPaise }).from(bankLines)
    .innerJoin(bankStatements, eq(bankStatements.id, bankLines.statementId))
    .where(and(eq(bankLines.firmId, firmId), eq(bankStatements.clientId, clientId), eq(bankStatements.parseStatus, 'parsed'), inArray(bankLines.extractedUtr, open.map((o) => o.t.utr!))));
  const fixed: string[] = [];
  for (const { t, caption } of open) {
    if (key(t.utr).length < 8) continue;
    const mine = lines.filter((l) => key(l.utr) === key(t.utr) && (l.debit || l.credit) === t.amountPaise);
    if (mine.length !== 1) continue; // a payment and its reversal share a number: not decided here
    const bank = mine[0]!.debit > 0 ? 'outflow' : 'inflow';
    const flags = t.validationFlags ?? [];
    const guessed = flags.includes('DIRECTION_GUESSED');
    if (t.direction === bank && !guessed) continue;
    const said = interpretCaption(caption, [], [])?.direction ?? null;
    if (said && said !== (bank === 'inflow' ? 'in' : 'out')) {
      if (t.reviewState === 'needs_review' && flags.includes('CAPTION_PURPOSE_MISMATCH')) continue;
      await tx.update(transactions).set({ reviewState: 'needs_review', validationFlags: [...new Set([...flags, 'CAPTION_PURPOSE_MISMATCH'])], updatedAt: new Date() }).where(eq(transactions.id, t.id));
      await audit(tx, { firmId, actorUserId: null, action: 'entry.direction_conflict', entity: 'transaction', entityId: t.id, meta: { read: t.direction, bank, line: mine[0]!.id } });
      continue;
    }
    // The other side of the payment is the name that was read, whichever side it was read on. The words were compared
    // with the wrong direction before: that doubt goes with it. Any other doubt still waits for a person.
    const other = t.partyName ?? (t.direction === 'inflow' ? t.payerName ?? t.payeeName : t.payeeName ?? t.payerName);
    const left = flags.filter((f) => f !== 'DIRECTION_GUESSED' && !(f === 'CAPTION_PURPOSE_MISMATCH' && said && t.direction !== bank));
    await tx.update(transactions).set({
      direction: bank, partyName: other, payerName: bank === 'inflow' ? other : null, payeeName: bank === 'outflow' ? other : null, validationFlags: left,
      ...(t.reviewState === 'needs_review' && left.length < flags.length && left.every((f) => f === 'DATE_STALE') ? { reviewState: 'auto_approved' as const } : {}), updatedAt: new Date(),
    }).where(eq(transactions.id, t.id));
    await audit(tx, { firmId, actorUserId: null, action: 'entry.direction_from_bank', entity: 'transaction', entityId: t.id, meta: { from: t.direction, to: bank, line: mine[0]!.id } });
    fixed.push(t.id);
  }
  if (fixed.length) logger.info({ firmId, clientId, fixed }, 'reconcile: direction taken from the bank line');
  return fixed;
}
