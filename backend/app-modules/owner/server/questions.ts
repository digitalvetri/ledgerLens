import 'server-only';
import { z } from 'zod';
import { and, deCapturePostings, desc, eq, inArray, isNull, notInArray, or, sql, transactions } from '@ledgerlens/db';
import { scheduleBooksSync } from '@ledgerlens/server';
import { baseTxnQuery, toDTO } from '../../ledger/server/transactions';
import { editTransaction, reviewTransaction, type EditInput } from '../../ledger/server/txn-actions';
import { heldForFix, inReviewQueue } from '../../review/server/review-filter';
import { explainedIn } from '../../data-entry/server/bankLineExplained';
import { HttpError } from '../../shared/server/context';
import { kanakkuWaiting } from './kanakku';
import type { OwnerContext } from './owner';

/** A bank statement line nothing explains yet: it has no voucher until the user says what it was (or sends its proof). */
const bankLineWaiting = () => and(eq(transactions.source, 'statement'), notInArray(transactions.reviewState, ['rejected', 'duplicate', 'needs_review']), sql`not ${explainedIn('transactions')}`)!;
/** Answered, but Books still could not post it: without asking again the money would be missing from the reports unseen. */
const notInBooks = () => and(inArray(transactions.reviewState, ['approved', 'auto_approved']), sql`exists (select 1 from de_capture_postings p where p.transaction_id = ${transactions.id} and p.status = 'failed')`)!;
/** What waits for the user: doubtful entries, entries held for a fix (nobody else sees them here), and bank lines with no proof. */
const waitsForUser = () => or(inReviewQueue(), heldForFix(), bankLineWaiting(), notInBooks())!;
/** …less the bank lines asked about together with a Kanakku payment. */
const notWith = (lineIds: string[]) => (lineIds.length ? or(isNull(transactions.bankLineId), notInArray(transactions.bankLineId, lineIds)) : undefined);

/**
 * Questions = everything of the business that waits for an answer, asked in plain words. The user either confirms the
 * entry (after correcting what is wrong: amount, date, in/out, who, what for) or says it is not a real entry. Of a bank
 * line only who / what for is asked: its amount and date are the bank's.
 */
export async function listQuestions(o: OwnerContext) {
  const { lineIds } = await kanakkuWaiting(o);
  const rows = await o.db((tx) =>
    baseTxnQuery(tx)
      .where(and(eq(transactions.firmId, o.firmId), eq(transactions.clientId, o.clientId), waitsForUser(), notWith(lineIds)))
      .orderBy(sql`${transactions.source} = 'statement'`, desc(transactions.txnAt), desc(transactions.createdAt))
      .limit(200),
  );
  const failed = rows.length ? new Map((await o.db((tx) => tx.select({ id: deCapturePostings.transactionId, error: deCapturePostings.error }).from(deCapturePostings).where(and(eq(deCapturePostings.firmId, o.firmId), eq(deCapturePostings.status, 'failed'), inArray(deCapturePostings.transactionId, rows.map((r) => r.t.id)))))).map((p) => [p.id, p.error])) : new Map<string, string | null>();
  return rows.map(toDTO).map((t) => ({
    id: t.id,
    amountPaise: t.amountPaise,
    txnAt: t.txnAt,
    direction: t.direction,
    party: t.partyName ?? (t.direction === 'inflow' ? t.payerName : t.payeeName) ?? null,
    narration: t.source === 'statement' ? null : (t.narration ?? t.remarks ?? null),
    /** a bank statement line: what the bank wrote */
    bankLine: t.source === 'statement' ? (t.narration ?? '') : null,
    sent: t.textBody ?? t.caption ?? null,
    sentAt: t.messageTs,
    problems: failed.has(t.id) ? [(failed.get(t.id) ?? 'It could not be added to your books.').replace(/ ?Not posted\.?$/, '').replace(/in the remarks/g, 'below')] : t.flags.map((f) => f.label),
    imageUrl: t.imageAvailable ? t.imageUrl : null,
    isPdf: t.isPdf,
  }));
}
export type Question = Awaited<ReturnType<typeof listQuestions>>[number];

export const answerSchema = z.object({
  action: z.enum(['confirm', 'ignore']),
  amountPaise: z.number().int().positive().nullable().optional(),
  txnAt: z.iso.datetime({ offset: true }).nullable().optional(),
  direction: z.enum(['outflow', 'inflow']).optional(),
  party: z.string().trim().max(200).optional(),
  narration: z.string().trim().max(500).optional(),
});

/** Applies the owner's answer to one of their own entries waiting in Review. */
export async function answerQuestion(o: OwnerContext, id: string, input: unknown) {
  const a = answerSchema.parse(input);
  const [t] = await o.db((tx) =>
    tx
      .select({ id: transactions.id, state: transactions.reviewState, source: transactions.source, amountPaise: transactions.amountPaise, txnAt: transactions.txnAt, direction: transactions.direction, partyName: transactions.partyName, narration: transactions.narration })
      .from(transactions)
      .where(and(eq(transactions.firmId, o.firmId), eq(transactions.clientId, o.clientId), eq(transactions.id, id), waitsForUser())),
  );
  if (!t) throw new HttpError(404, 'This question is already answered.');
  if (t.source === 'statement') {
    if (a.action === 'ignore') throw new HttpError(400, 'The bank shows this payment, so it cannot be removed. Say what it was for.');
    if (!a.party && !a.narration) throw new HttpError(400, 'Say who it was or what it was for');
    await editTransaction(o, id, { ...(a.party ? { partyName: a.party } : {}), ...(a.narration ? { remarks: a.narration } : {}) });
    return reviewTransaction(o, id, { action: 'approve', note: 'User explained the bank line' });
  }
  if (a.action === 'ignore') return reviewTransaction(o, id, { action: 'reject', note: 'Owner: not a real entry' });
  const patch: EditInput = {};
  if (a.amountPaise != null && a.amountPaise !== t.amountPaise) patch.amountPaise = a.amountPaise;
  if (a.txnAt && a.txnAt !== t.txnAt?.toISOString()) patch.txnAt = a.txnAt;
  if (a.direction && a.direction !== t.direction) patch.direction = a.direction;
  if (a.party && a.party !== (t.partyName ?? '')) patch.partyName = a.party;
  if (a.narration && a.narration !== (t.narration ?? '')) Object.assign(patch, { narration: a.narration, remarks: a.narration }); // (the remarks are what Books goes by, over the caption)
  if (Object.keys(patch).length) await editTransaction(o, id, patch);
  if (t.state !== 'needs_review') {
    // Answered before, but not in Books: tried again with the new words.
    await o.db((tx) => tx.delete(deCapturePostings).where(and(eq(deCapturePostings.firmId, o.firmId), eq(deCapturePostings.transactionId, id), eq(deCapturePostings.status, 'failed'))));
    return scheduleBooksSync(o.firmId, o.clientId, 'owner-answer');
  }
  return reviewTransaction(o, id, { action: 'approve', note: 'Owner confirmed' });
}

/** How many questions are waiting for the user. */
export async function questionCount(o: OwnerContext): Promise<number> {
  const k = await kanakkuWaiting(o);
  const [r] = await o.db((tx) =>
    tx.select({ n: sql<number>`count(*)::int` }).from(transactions).where(and(eq(transactions.firmId, o.firmId), eq(transactions.clientId, o.clientId), waitsForUser(), notWith(k.lineIds))),
  );
  return (r?.n ?? 0) + k.count;
}
