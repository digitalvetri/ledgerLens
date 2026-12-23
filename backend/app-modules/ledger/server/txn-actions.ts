import 'server-only';
import { z } from 'zod';
import { isValidUtr, normalizeUtr, validate, type Normalized } from '@ledgerlens/core';
import { and, bankAccounts, captures, eq, inArray, ne, notInArray, transactionEdits, transactions } from '@ledgerlens/db';

/** Fields whose change alters the accounting: edited by one person, approved by another. */
export const MATERIAL_FIELDS = ['created', 'amountPaise', 'txnAt', 'direction', 'payerName', 'payeeName', 'partyName', 'accountId', 'txnStatus'];
import type { AccountingIntent } from '@ledgerlens/core/caption-accounting';
import { audit, pairCashLeg, releaseBankLine, scheduleBooksSync, scheduleRetally } from '@ledgerlens/server';
import { explainedIn } from '@ledgerlens/server/bank-line-explained';
import { HttpError, type FirmContext } from '../../shared/server/context';
import { doubtsKept, openDoubts } from './doubts';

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
    // Books (§5.4) inline edits: party, narration and "Paid via". A manual Paid via is never overwritten.
    partyName: z.string().trim().max(200).nullable(),
    narration: z.string().trim().max(500).nullable(),
    accountId: z.uuid().nullable(),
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
    if (patch.partyName === '') patch.partyName = null;
    if (patch.narration === '') patch.narration = null;
    let newKind: 'bank' | 'cash' | null = null;
    if (patch.accountId) {
      const [a] = await tx.select({ id: bankAccounts.id, kind: bankAccounts.kind }).from(bankAccounts).where(and(eq(bankAccounts.firmId, c.firmId), eq(bankAccounts.id, patch.accountId), t.clientId ? eq(bankAccounts.clientId, t.clientId) : undefined));
      if (!a || !t.clientId) throw new HttpError(400, 'That account does not belong to this client');
      newKind = a.kind;
    }
    // "Paid via" decides cash: the cash mark (pay_mode) follows it, so an entry moved to a bank is checked against
    // the bank, and one moved to Cash (or to Not known yet) leaves the other book.
    const payModeSet: { payMode?: 'cash' | 'unknown' } = {};
    if (patch.accountId !== undefined && patch.accountId !== t.accountId) {
      if (t.transferId) {
        const [cur] = t.accountId ? await tx.select({ kind: bankAccounts.kind }).from(bankAccounts).where(eq(bankAccounts.id, t.accountId)) : [];
        if (!patch.accountId || cur?.kind !== newKind) throw new HttpError(400, 'This entry is one side of a cash withdrawal or deposit. Change it to another account of the same kind, or reject the transfer.');
      }
      if (newKind === 'cash') {
        payModeSet.payMode = 'cash';
        await releaseBankLine(tx, c.firmId, t);
      } else if (t.payMode === 'cash') payModeSet.payMode = 'unknown';
    }
    const [cap] = t.captureId ? await tx.select({ messageTs: captures.messageTs }).from(captures).where(eq(captures.id, t.captureId)) : [];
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
    const BOOK_FIELDS: (keyof EditInput)[] = ['partyName', 'narration', 'accountId'];
    if (changed.every((k) => BOOK_FIELDS.includes(k))) {
      // Book-only edits: no extraction fields changed, so flags stay as they are (manual entries have no capture).
      await tx
        .update(transactions)
        .set({
          ...(changed.includes('partyName') ? { partyName: patch.partyName ?? null } : {}),
          ...(changed.includes('narration') ? { narration: patch.narration ?? null } : {}),
          ...(changed.includes('accountId') ? { accountId: patch.accountId ?? null, accountSource: 'manual' as const, ...payModeSet } : {}),
        })
        .where(eq(transactions.id, id));
      await audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: 'transaction.edit', entity: 'transaction', entityId: id, meta: { fields: changed } });
      if (changed.includes('accountId')) await scheduleRetally(tx, c.firmId, t.clientId, t.txnAt, 'paid via changed');
      else await scheduleBooksSync(c.firmId, t.clientId, 'entry edited');
      return { changed };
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
      txnAt: next.txnAt ?? cap?.messageTs ?? t.createdAt,
      txnAtFromMessage: !next.txnAt,
      utr: next.utr,
      utrRaw: next.utr,
      upiTxnId: next.upiTxnId,
      txnStatus: next.txnStatus,
      payerVpa: next.payerVpa,
      payeeVpa: next.payeeVpa,
      fieldConfidence: conf,
    } as unknown as Normalized;
    const v = validate(n, { messageTs: cap?.messageTs ?? t.createdAt, maxAmountPaise: c.firm.settings.max_amount_paise, issues });
    // A doubt about the words (amount, purpose, party…) stays until its own field is filled in.
    const keep = [...t.validationFlags.filter((f) => f.startsWith('DUP_')), ...doubtsKept(t.validationFlags, changed)];
    await tx
      .update(transactions)
      .set({ ...patch, ...(changed.includes('accountId') ? { accountSource: 'manual' as const, ...payModeSet } : {}), txnAt: next.txnAt, fieldConfidence: conf, validationFlags: [...new Set([...v.flags, ...keep])] })
      .where(eq(transactions.id, id));
    await audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: 'transaction.edit', entity: 'transaction', entityId: id, meta: { fields: changed } });
    await scheduleBooksSync(c.firmId, t.clientId, 'entry edited');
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
    // A date is never guessed: an entry with no date is not approved until its date is entered (from the client).
    if (action === 'approve' && !t.txnAt) throw new HttpError(400, 'Enter the date before approving (ask the client if it is not on the document)');
    // A move between the client's own accounts is not booked until a person says which accounts (or who was paid instead).
    const move = (t.extractionRaw as { caption?: { acct?: AccountingIntent } } | null)?.caption?.acct;
    if (action === 'approve' && !t.partyName && (move?.ownMove || t.validationFlags.includes('BANK_UNCLEAR'))) throw new HttpError(400, 'Choose which bank account the money left and reached before approving');
    // A bank line is no entry until a person says what it was: approving alone would book it to nobody.
    if (action === 'approve' && t.source === 'statement') {
      const [x] = await tx.select({ ok: explainedIn('transactions') }).from(transactions).where(eq(transactions.id, id));
      if (!x?.ok) throw new HttpError(400, 'Say who it was or what it was for before approving this bank line');
    }
    // Approving confirms what is shown; it cannot supply what is missing.
    if (action === 'approve') {
      const edits = await tx.select({ field: transactionEdits.field, to: transactionEdits.newValue }).from(transactionEdits).where(and(eq(transactionEdits.firmId, c.firmId), eq(transactionEdits.transactionId, id)));
      const [cap] = t.captureId ? await tx.select({ body: captures.textBody, caption: captures.caption }).from(captures).where(eq(captures.id, t.captureId)) : [];
      const doubts = openDoubts(
        { flags: t.validationFlags, amountPaise: t.amountPaise, partyName: t.partyName ?? t.payeeName ?? t.payerName, text: cap?.body ?? cap?.caption ?? t.narration ?? '' },
        new Set(edits.filter((e) => e.to?.trim()).map((e) => e.field)),
      );
      if (doubts.length) throw new HttpError(400, `${doubts[0]}.`);
    }
    // Maker-checker: whoever changed the money facts of an entry (amount, date, direction, party, account) is not
    // the one who approves it. The firm owner may (a one-person firm must be able to work); it is recorded.
    if (action === 'approve' && c.role !== 'owner') {
      const [mine] = await tx
        .select({ id: transactionEdits.id })
        .from(transactionEdits)
        .where(and(eq(transactionEdits.firmId, c.firmId), eq(transactionEdits.transactionId, id), eq(transactionEdits.userId, c.user.id), inArray(transactionEdits.field, MATERIAL_FIELDS)))
        .limit(1);
      if (mine) throw new HttpError(403, 'You changed this entry, so another person must approve it (maker-checker).');
    }
    await tx
      .update(transactions)
      .set({ reviewState: state[action], reviewedBy: c.user.id, reviewedAt: new Date(), duplicateOf: action === 'duplicate' ? (duplicateOf ?? t.duplicateOf) : action === 'approve' ? null : t.duplicateOf })
      .where(eq(transactions.id, id));
    await tx.insert(transactionEdits).values({ firmId: c.firmId, transactionId: id, userId: c.user.id, field: 'review_state', oldValue: t.reviewState, newValue: state[action] });
    // Rejected / duplicate entries leave the tally: free their bank line now. Any review change re-runs the tally so
    // Statements and Tally agree (an approved or reopened entry may match a line again).
    if (action === 'reject' || action === 'duplicate') await releaseBankLine(tx, c.firmId, t);
    // A bank <-> cash transfer is one event: its other side follows (reject both, restore both).
    if (t.transferId && action !== 'duplicate') {
      const others = await tx.select().from(transactions).where(and(eq(transactions.firmId, c.firmId), eq(transactions.transferId, t.transferId), ne(transactions.id, id)));
      for (const o of others) {
        if (o.reviewState === state[action]) continue;
        await tx.update(transactions).set({ reviewState: state[action], reviewedBy: c.user.id, reviewedAt: new Date() }).where(eq(transactions.id, o.id));
        await tx.insert(transactionEdits).values({ firmId: c.firmId, transactionId: o.id, userId: c.user.id, field: 'review_state', oldValue: o.reviewState, newValue: state[action] });
        if (action === 'reject') await releaseBankLine(tx, c.firmId, o);
      }
    }
    // A message's bank <-> cash move approved by hand gets its cash side, as one that posts by itself does.
    if (action === 'approve' && move?.sure && move.contra && (move.contra.from === 'cash' || move.contra.to === 'cash')) await pairCashLeg(tx, c.firmId, id);
    if (state[action] !== t.reviewState) await scheduleRetally(tx, c.firmId, t.clientId, t.txnAt, `review-${action}`);
    await audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: `transaction.${action}`, entity: 'transaction', entityId: id, meta: { from: t.reviewState, note, transferId: t.transferId ?? undefined } });
    return { reviewState: state[action] };
  });
}
