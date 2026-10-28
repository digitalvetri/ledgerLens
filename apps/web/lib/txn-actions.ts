import 'server-only';
import { z } from 'zod';
import { isValidUtr, normalizeUtr, validate, type Normalized } from '@ledgerlens/core';
import { and, captures, eq, ne, notInArray, transactionEdits, transactions } from '@ledgerlens/db';
import { audit } from '@ledgerlens/server';
import { HttpError, type FirmContext } from './context';

export const editSchema = z
  .object({
    amountPaise: z.number().int().positive().nullable(),
    txnAt: z.iso.datetime({ offset: true }).nullable(),
    utr: z.string().nullable(),
    upiTxnId: z.string().max(64).nullable(),
    provider: z.enum(['gpay', 'phonepe', 'paytm', 'bhim', 'bank_app', 'other']),
    txnStatus: z.enum(['success', 'failed', 'pending', 'unknown']),
    payerName: z.string().max(200).nullable(),
    payerVpa: z.string().max(260).nullable(),
    payeeName: z.string().max(200).nullable(),
    payeeVpa: z.string().max(260).nullable(),
    remarks: z.string().max(500).nullable(),
    direction: z.enum(['outflow', 'inflow', 'unknown']),
  })
  .partial();
export type EditInput = z.infer<typeof editSchema>;

const fmt = (v: unknown) => (v == null ? null : v instanceof Date ? v.toISOString() : String(v));

/** Edits fields; every change is an append-only transaction_edits row (§1 point 5). Flags are recomputed. */
export async function editTransaction(c: FirmContext, id: string, input: EditInput) {
  const patch = editSchema.parse(input);
  if (patch.utr !== undefined && patch.utr !== null) {
    const u = normalizeUtr(patch.utr);
    if (!u || !isValidUtr(u)) throw new HttpError(400, 'UTR must be exactly 12 digits');
    patch.utr = u;
  }
  return c.db(async (tx) => {
    const [t] = await tx.select().from(transactions).where(and(eq(transactions.firmId, c.firmId), eq(transactions.id, id)));
    if (!t) throw new HttpError(404, 'not found');
    const [cap] = await tx.select({ messageTs: captures.messageTs }).from(captures).where(eq(captures.id, t.captureId));
    if (patch.utr && patch.utr !== t.utr) {
      const [dup] = await tx
        .select({ id: transactions.id, shortId: transactions.shortId })
        .from(transactions)
        .where(and(eq(transactions.firmId, c.firmId), eq(transactions.utr, patch.utr), ne(transactions.id, id), notInArray(transactions.reviewState, ['duplicate', 'rejected'])));
      if (dup) throw new HttpError(409, `UTR already recorded on transaction ${dup.shortId} — mark this one as duplicate instead`, { duplicateOf: dup.id });
    }
    const next = { ...t, ...patch, txnAt: patch.txnAt !== undefined ? (patch.txnAt ? new Date(patch.txnAt) : null) : t.txnAt };
    const changed = (Object.keys(patch) as (keyof EditInput)[]).filter((k) => fmt(t[k]) !== fmt(next[k]));
    if (!changed.length) return { changed: [] };
    for (const k of changed) {
      await tx.insert(transactionEdits).values({ firmId: c.firmId, transactionId: id, userId: c.user.id, field: k, oldValue: fmt(t[k]), newValue: fmt(next[k]) });
    }
    // Human-entered values are fully confident; recompute flags from the edited values.
    const conf = { ...t.fieldConfidence };
    if (changed.includes('amountPaise')) conf.amount = 1;
    if (changed.includes('utr')) conf.utr = 1;
    if (changed.includes('txnAt')) conf.txn_datetime = 1;
    if (changed.includes('txnStatus')) conf.txn_status = 1;
    // Model-reported issues (multiple_transactions, edited_suspected) stay flagged after edits; a reviewer
    // clears them by approving, which is recorded.
    const issues = (t.extractionRaw as { attempts?: { raw?: { issues?: string[] } }[] } | null)?.attempts?.at(-1)?.raw?.issues ?? [];
    const n = {
      amountPaise: next.amountPaise,
      txnAt: next.txnAt ?? cap!.messageTs,
      txnAtFromMessage: !next.txnAt,
      utr: next.utr,
      utrRaw: next.utr,
      upiTxnId: next.upiTxnId,
      txnStatus: next.txnStatus,
      payerVpa: next.payerVpa,
      payeeVpa: next.payeeVpa,
      fieldConfidence: conf,
    } as unknown as Normalized;
    const v = validate(n, { messageTs: cap!.messageTs, maxAmountPaise: c.firm.settings.max_amount_paise, issues });
    const keep = t.validationFlags.filter((f) => f.startsWith('DUP_'));
    await tx
      .update(transactions)
      .set({ ...patch, txnAt: next.txnAt, fieldConfidence: conf, validationFlags: [...new Set([...v.flags, ...keep])] })
      .where(eq(transactions.id, id));
    await audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: 'transaction.edit', entity: 'transaction', entityId: id, meta: { fields: changed } });
    return { changed };
  });
}

export const reviewSchema = z.object({ action: z.enum(['approve', 'reject', 'duplicate', 'reopen']), duplicateOf: z.uuid().optional(), note: z.string().max(500).optional() });

export async function reviewTransaction(c: FirmContext, id: string, input: z.infer<typeof reviewSchema>) {
  const { action, duplicateOf, note } = reviewSchema.parse(input);
  const state = { approve: 'approved', reject: 'rejected', duplicate: 'duplicate', reopen: 'needs_review' } as const;
  return c.db(async (tx) => {
    const [t] = await tx.select().from(transactions).where(and(eq(transactions.firmId, c.firmId), eq(transactions.id, id)));
    if (!t) throw new HttpError(404, 'not found');
    if (action === 'approve' && t.utr) {
      const [dup] = await tx
        .select({ shortId: transactions.shortId })
        .from(transactions)
        .where(and(eq(transactions.firmId, c.firmId), eq(transactions.utr, t.utr), ne(transactions.id, id), notInArray(transactions.reviewState, ['duplicate', 'rejected'])));
      if (dup && t.reviewState === 'duplicate') throw new HttpError(409, `UTR already recorded on ${dup.shortId}`);
    }
    if (action === 'approve' && t.amountPaise == null) throw new HttpError(400, 'Enter the amount before approving');
    await tx
      .update(transactions)
      .set({ reviewState: state[action], reviewedBy: c.user.id, reviewedAt: new Date(), duplicateOf: action === 'duplicate' ? (duplicateOf ?? t.duplicateOf) : action === 'approve' ? null : t.duplicateOf })
      .where(eq(transactions.id, id));
    await tx.insert(transactionEdits).values({ firmId: c.firmId, transactionId: id, userId: c.user.id, field: 'review_state', oldValue: t.reviewState, newValue: state[action] });
    await audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: `transaction.${action}`, entity: 'transaction', entityId: id, meta: { from: t.reviewState, note } });
    return { reviewState: state[action] };
  });
}
