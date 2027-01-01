/**
 * Book entries (ADR 0006): one payment = one entry; every proof (screenshot / bill / text) is a row in entry_proofs.
 * Pure decisions live in @ledgerlens/core (books.ts, proof-merge.ts); this module only reads/writes the database.
 */
import { assignAccount, DEFAULT_TZ, findSameInvoiceMessage, findSamePayment, FLAG_META, FLAGS, holdKind, LOW_CONF_THRESHOLD, shortId, type FlagCode, type AssignInput, type BookAccount, type Candidate, type MergeDecision, type NewProof, type ProofKind } from '@ledgerlens/core';
import { and, auditLog, bankAccounts, bankLines, bankStatements, captures, desc, entryProofs, eq, firms, gte, isNull, lte, ne, notInArray, sql, transactions, type Tx } from '@ledgerlens/db';
import { randomUUID } from 'node:crypto';
import { cashAccountId } from './bank-accounts';
import { enqueue } from './queues';

const DAY = 86_400_000;

export async function clientAccounts(tx: Tx, firmId: string, clientId: string): Promise<BookAccount[]> {
  const rows = await tx.select().from(bankAccounts).where(and(eq(bankAccounts.firmId, firmId), eq(bankAccounts.clientId, clientId)));
  return rows.map((a) => ({ id: a.id, kind: a.kind, bankName: a.bankName, accountMasked: a.accountMasked, last4: a.last4, nickname: a.nickname, accountType: a.accountType, calledAs: a.calledAs, archived: !!a.archivedAt }));
}

export async function pickAccount(tx: Tx, firmId: string, clientId: string | null, input: AssignInput): Promise<string | null> {
  if (!clientId) return null;
  return assignAccount(input, await clientAccounts(tx, firmId, clientId));
}

/**
 * The bank a payment is from when its message names none: the bank whose opening balance was told ("opening balance of
 * 2000 in HDFC"), the latest one when several were told one after another. In a User login an opening typed on the
 * account counts the same. Several told in one message (one time on all of them): not guessed.
 */
export async function homeBankId(tx: Tx, firmId: string, clientId: string | null): Promise<string | null> {
  if (!clientId) return null;
  const rows = await tx
    .select({ id: bankAccounts.id, day: bankAccounts.openingDate, at: bankAccounts.updatedAt })
    .from(bankAccounts)
    .innerJoin(firms, eq(firms.id, bankAccounts.firmId))
    .where(and(eq(bankAccounts.firmId, firmId), eq(bankAccounts.clientId, clientId), eq(bankAccounts.kind, 'bank'), isNull(bankAccounts.archivedAt),
      sql`(${bankAccounts.openingFromMessage} or (${firms.kind} = 'user' and (${bankAccounts.openingDate} is not null or ${bankAccounts.openingBalancePaise} <> 0)))`))
    .orderBy(sql`${bankAccounts.openingDate} desc nulls last`, desc(bankAccounts.updatedAt))
    .limit(2);
  const [a, b] = rows;
  return a && !(b && b.day === a.day && b.at.getTime() === a.at.getTime()) ? a.id : null;
}

/** Live entries of the client with the same amount within ±2 days, with the kinds of proof they already hold. */
export async function mergeCandidates(tx: Tx, firmId: string, clientId: string, amountPaise: number, at: Date, excludeId?: string): Promise<Candidate[]> {
  const rows = await tx
    .select({
      id: transactions.id,
      clientId: transactions.clientId,
      amountPaise: transactions.amountPaise,
      direction: transactions.direction,
      txnAt: transactions.txnAt,
      reviewState: transactions.reviewState,
      source: transactions.source,
      partyName: transactions.partyName,
      billNo: transactions.billNo,
      billKind: transactions.billKind,
      transferId: transactions.transferId,
      payMode: transactions.payMode,
      utr: transactions.utr,
      bankRef: sql<string | null>`(select l.extracted_utr from bank_lines l where l.id = "transactions"."bank_line_id")`,
      // Fully qualified: an unqualified "id" inside the subquery would bind to entry_proofs.id.
      kinds: sql<string[]>`coalesce((select array_agg(distinct p.kind::text) from entry_proofs p where p.transaction_id = "transactions"."id"), '{}')`,
    })
    .from(transactions)
    .where(
      and(
        eq(transactions.firmId, firmId),
        eq(transactions.clientId, clientId),
        eq(transactions.amountPaise, amountPaise),
        notInArray(transactions.reviewState, ['rejected', 'duplicate']),
        excludeId ? ne(transactions.id, excludeId) : undefined,
        sql`(${transactions.txnAt} is null or ${transactions.txnAt} between ${new Date(at.getTime() - 8 * DAY).toISOString()}::timestamptz and ${new Date(at.getTime() + 8 * DAY).toISOString()}::timestamptz or ${transactions.billNo} is not null)`,
      ),
    )
    .limit(50);
  return rows.map((r) => ({
    id: r.id,
    clientId: r.clientId!,
    amountPaise: r.amountPaise ?? 0,
    direction: r.direction,
    txnAt: r.txnAt,
    reviewState: r.reviewState,
    source: r.source,
    // The entry's own source counts as a proof it holds (rows written before entry_proofs existed have none).
    proofKinds: [...new Set([...((r.kinds ?? []) as ProofKind[]), ...(r.source === 'manual' || r.source === 'statement' || r.source === 'kanakku' ? [] : [r.source as ProofKind])])],
    partyName: r.partyName,
    billNo: r.billNo,
    utr: r.utr,
    bankRef: r.bankRef,
    invoice: r.billKind === 'sale' || r.billKind === 'purchase',
    billKind: r.billKind,
    transfer: !!r.transferId,
    cash: r.payMode === 'cash',
  }));
}

/**
 * One writer per client at a time for anything that makes, merges or matches entries (WhatsApp, Client Documents,
 * statement matching, manual match). Held until the transaction ends; a second worker waits, then sees what the first
 * one wrote — so the same payment arriving twice at once is merged / caught, never entered twice.
 */
export async function lockClient(tx: Tx, clientId: string | null | undefined): Promise<void> {
  if (clientId) await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'client-entries:' + clientId}, 0))`);
}

/** Retired statement entries carry this reviewer (kept as rejected, for the audit trail). */
export const STATEMENT_ACTOR = 'bank-statement';

/**
 * A proof (screenshot, payment list row, transfer…) now carries this bank line: the line's own statement entry steps
 * aside in the same transaction, so the payment is never in Books twice (as the proof and as an unmatched bank line).
 * Kept as rejected with the reason, for the audit trail.
 */
export async function retireStatementEntry(tx: Tx, firmId: string, bankLineId: string, keepId?: string): Promise<number> {
  const r = await tx
    .update(transactions)
    .set({ reviewState: 'rejected', remarks: 'Replaced: a proof now covers this bank line', reviewedBy: STATEMENT_ACTOR, reviewedAt: new Date() })
    .where(and(eq(transactions.firmId, firmId), eq(transactions.bankLineId, bankLineId), eq(transactions.source, 'statement'), keepId ? ne(transactions.id, keepId) : undefined, notInArray(transactions.reviewState, ['rejected', 'duplicate'])))
    .returning({ id: transactions.id });
  return r.length;
}

/**
 * A sale / purchase invoice is its own entry (it becomes a Sales / Purchase voucher), never merged with a payment:
 * the payment for it is a separate Receipt / Payment that settles the party. The same invoice sent again is still
 * caught as a duplicate.
 */
export async function decideMerge(tx: Tx, firmId: string, p: NewProof & { invoice?: boolean; billKind?: string | null }, tz: string): Promise<{ decision: MergeDecision; candidates: Candidate[] }> {
  await lockClient(tx, p.clientId);
  const all = await mergeCandidates(tx, firmId, p.clientId, p.amountPaise, p.txnAt);
  if (p.invoice) {
    const sameInvoice = all.filter((c) => c.invoice);
    const d = findSamePayment(p, sameInvoice, tz);
    return { decision: d.action === 'duplicate' ? d : findSameInvoiceMessage(p, all, tz), candidates: sameInvoice };
  }
  const candidates = all.filter((c) => !c.invoice && !NOT_PAYMENTS.has(c.billKind ?? '')
    // A move to the client's own cash is not a payment to anyone (its bank side can still get its bank slip).
    && !(c.transfer && (c.cash || p.kind === 'text')));
  return { decision: findSamePayment(p, candidates, tz), candidates };
}

/**
 * "May be the same payment" asked of a payment proof, answered by the bank: the proof's UPI number is the one on its
 * own statement line, and no other entry can be that payment. The question goes; the entry leaves Review when it was
 * the only thing holding it and the proof was read surely. Anything else that fits still waits for a person.
 */
export async function settleSamePayment(tx: Tx, firmId: string, clientId: string): Promise<number> {
  const asked = await tx.select({ t: transactions, ref: bankLines.extractedUtr }).from(transactions)
    .innerJoin(bankLines, eq(bankLines.id, transactions.bankLineId))
    .where(and(eq(transactions.firmId, firmId), eq(transactions.clientId, clientId), eq(transactions.source, 'screenshot'), eq(transactions.reviewState, 'needs_review'),
      isNull(transactions.reviewedBy), eq(bankLines.matchState, 'matched'), sql`${transactions.validationFlags} @> array['POSSIBLE_SAME_PAYMENT']::text[]`));
  let settled = 0;
  for (const { t, ref } of asked) {
    if (!t.utr || t.utr !== ref || t.amountPaise == null || !t.txnAt) continue;
    const { decision } = await decideMerge(tx, firmId, { kind: 'screenshot', clientId, amountPaise: t.amountPaise, direction: t.direction, txnAt: t.txnAt, utr: t.utr, merchant: t.partyName ?? (t.direction === 'inflow' ? t.payerName : t.payeeName) }, DEFAULT_TZ);
    if (decision.action !== 'new') continue;
    const flags = t.validationFlags.filter((f) => f !== 'POSSIBLE_SAME_PAYMENT');
    await tx.update(transactions).set({ validationFlags: flags, ...(holdKind(flags) || (t.overallConfidence ?? 0) < LOW_CONF_THRESHOLD ? {} : { reviewState: 'auto_approved' as const }), updatedAt: new Date() }).where(eq(transactions.id, t.id));
    await tx.insert(auditLog).values({ firmId, action: 'entry.different_payment', entity: 'transaction', entityId: t.id, meta: { by: 'bank line with the same UPI number', utr: t.utr } });
    settled++;
  }
  return settled;
}

/**
 * A payment proof whose UPI number is on a bank line with another amount: one of the two was read wrongly, and the bank
 * is right about its own money. The entry waits for a person to correct it; once both agree the question goes. An entry
 * a person has reviewed is theirs.
 */
export async function checkBankAmounts(tx: Tx, firmId: string, clientId: string): Promise<number> {
  const rows = await tx.select({ t: transactions, debit: bankLines.debitPaise, credit: bankLines.creditPaise, ref: bankLines.extractedUtr }).from(transactions)
    .innerJoin(bankLines, eq(bankLines.id, transactions.bankLineId))
    .where(and(eq(transactions.firmId, firmId), eq(transactions.clientId, clientId), eq(transactions.source, 'screenshot'), isNull(transactions.reviewedBy), isNull(transactions.billKind),
      eq(bankLines.matchState, 'matched'), sql`${transactions.reviewState} in ('auto_approved', 'needs_review')`,
      sql`(${transactions.amountPaise} is distinct from greatest(${bankLines.debitPaise}, ${bankLines.creditPaise}) or ${transactions.validationFlags} @> array['BANK_AMOUNT_MISMATCH']::text[])`));
  let changed = 0;
  for (const { t, debit, credit, ref } of rows) {
    const has = t.validationFlags.includes('BANK_AMOUNT_MISMATCH');
    const differs = !!t.utr && t.utr === ref && t.amountPaise != null && t.amountPaise !== Math.max(debit, credit);
    if (has === differs) continue;
    const flags = differs ? [...t.validationFlags, 'BANK_AMOUNT_MISMATCH'] : t.validationFlags.filter((f) => f !== 'BANK_AMOUNT_MISMATCH');
    const free = !holdKind(flags) && (t.overallConfidence ?? 0) >= LOW_CONF_THRESHOLD;
    await tx.update(transactions).set({ validationFlags: flags, ...(differs ? { reviewState: 'needs_review' as const } : free ? { reviewState: 'auto_approved' as const } : {}), updatedAt: new Date() }).where(eq(transactions.id, t.id));
    await tx.insert(auditLog).values({ firmId, action: differs ? 'entry.bank_amount_differs' : 'entry.bank_amount_agrees', entity: 'transaction', entityId: t.id, meta: { utr: t.utr, entryPaise: t.amountPaise, bankPaise: Math.max(debit, credit) } });
    changed++;
  }
  return changed;
}

/** Entries that moved no money: a payment is never taken to be one of them. */
const NOT_PAYMENTS = new Set(['sale', 'purchase', 'sale_return', 'purchase_return', 'journal']);

/**
 * The live entry of the message a WhatsApp reply quotes (same group): replying to a screenshot, or sending the
 * screenshot as a reply to the message, says outright that the two belong together.
 */
export async function entryOfQuoted(tx: Tx, firmId: string, clientGroupId: string | null, quotedMessageId: string | null): Promise<typeof transactions.$inferSelect | null> {
  if (!quotedMessageId || !clientGroupId) return null;
  const rows = await tx
    .select({ t: transactions })
    .from(captures)
    .innerJoin(entryProofs, eq(entryProofs.captureId, captures.id))
    .innerJoin(transactions, eq(transactions.id, entryProofs.transactionId))
    .where(and(eq(captures.firmId, firmId), eq(captures.clientGroupId, clientGroupId), eq(captures.waMessageId, quotedMessageId), notInArray(transactions.reviewState, ['rejected', 'duplicate'])));
  return rows.length === 1 ? rows[0]!.t : null;
}

/**
 * A message says money moved between the client's bank and cash: the entry gets its other side (the same pair a
 * bank ↔ cash transfer entered by hand has), so both books are right and Books writes one Contra.
 */
export async function pairCashLeg(tx: Tx, firmId: string, entryId: string): Promise<void> {
  const [t] = await tx.select().from(transactions).where(and(eq(transactions.firmId, firmId), eq(transactions.id, entryId)));
  if (!t || t.transferId || !t.clientId || !['auto_approved', 'approved'].includes(t.reviewState)) return;
  const transferId = randomUUID();
  await tx.update(transactions).set({ transferId, partyName: 'Cash in hand' }).where(eq(transactions.id, t.id));
  await insertEntry(
    tx,
    {
      firmId,
      clientId: t.clientId,
      clientGroupId: t.clientGroupId,
      captureId: null,
      source: 'manual',
      reviewState: t.reviewState,
      amountPaise: t.amountPaise,
      txnAt: t.txnAt,
      txnStatus: 'success',
      direction: t.direction === 'inflow' ? 'outflow' : 'inflow',
      accountId: await cashAccountId(tx, firmId, t.clientId),
      payMode: 'cash',
      partyName: 'Bank',
      narration: t.narration,
      accountSource: 'auto',
      fieldConfidence: t.fieldConfidence,
      valueSources: t.valueSources,
      transferId,
    },
    null,
  );
}

type TxnInsert = Omit<typeof transactions.$inferInsert, 'shortId'>;

/** Inserts the entry and its primary proof row. Retries on the (rare) short-id collision. */
/**
 * The live entry that already holds this invoice (same key as the database's txn_invoice_uq, computed by the same
 * function), or null. Used when the database refuses a second copy: the newcomer is kept, marked duplicate of it.
 */
export async function invoiceTwin(tx: Tx, v: Pick<TxnInsert, 'firmId' | 'clientId' | 'source' | 'billKind' | 'billTax' | 'partyName' | 'billNo' | 'amountPaise' | 'txnAt'>): Promise<string | null> {
  if (!v.clientId) return null;
  const gstin = (v.billTax as { partyGstin?: string | null } | null | undefined)?.partyGstin ?? null;
  const r = await tx.execute<{ id: string }>(sql`
    select id from transactions
    where firm_id = ${v.firmId} and client_id = ${v.clientId} and review_state not in ('duplicate', 'rejected')
      and invoice_key = txn_invoice_key(${v.source ?? null}, ${v.billKind ?? null}, ${gstin}, ${v.partyName ?? null}, ${v.billNo ?? null}, ${v.amountPaise ?? null}::bigint, ${v.txnAt ?? null}::timestamptz)
    limit 1`);
  return (r as unknown as { rows?: { id: string }[] }).rows?.[0]?.id ?? (r as unknown as { id: string }[])[0]?.id ?? null;
}

/** The database refused a second live copy of an invoice: keep the newcomer as its marked duplicate (audit trail). */
export async function asInvoiceDuplicate<T extends TxnInsert>(tx: Tx, v: T): Promise<T> {
  return { ...v, reviewState: 'duplicate', duplicateOf: await invoiceTwin(tx, v), validationFlags: [...(v.validationFlags ?? []), FLAGS.DUP_INVOICE] };
}

export async function insertEntry(tx: Tx, v: TxnInsert, proof: { captureId: string; kind: ProofKind } | null): Promise<string> {
  let id: string | null = null;
  for (let i = 0; i < 4 && !id; i++) {
    const sp = `se_${i}`;
    await tx.execute(sql.raw(`savepoint ${sp}`));
    try {
      const [row] = await tx.insert(transactions).values({ ...v, shortId: shortId(8) }).returning({ id: transactions.id });
      await tx.execute(sql.raw(`release savepoint ${sp}`));
      id = row!.id;
    } catch (e) {
      await tx.execute(sql.raw(`rollback to savepoint ${sp}`));
      const msg = String((e as { cause?: unknown }).cause ?? e);
      // The same invoice arrived twice (another channel, another file, a retry): kept, marked duplicate.
      if (msg.includes('txn_invoice_uq') && v.reviewState !== 'duplicate') {
        v = await asInvoiceDuplicate(tx, v);
        continue;
      }
      if (!msg.includes('txn_firm_short_uq')) throw e;
    }
  }
  if (!id) throw new Error('could not insert entry');
  if (proof) await tx.insert(entryProofs).values({ firmId: v.firmId, transactionId: id, captureId: proof.captureId, kind: proof.kind, isPrimary: true }).onConflictDoNothing();
  return id;
}

/** Adds an extra (non-primary) proof and fills only the entry's empty fields. */
export async function attachProof(
  tx: Tx,
  p: { firmId: string; entryId: string; captureId: string; kind: ProofKind; fill?: Partial<Pick<typeof transactions.$inferInsert, 'partyName' | 'billNo' | 'payMode' | 'cardLast4' | 'narration' | 'accountId'>>; actor?: string | null },
) {
  await tx.insert(entryProofs).values({ firmId: p.firmId, transactionId: p.entryId, captureId: p.captureId, kind: p.kind, isPrimary: false }).onConflictDoNothing();
  const [t] = await tx.select().from(transactions).where(eq(transactions.id, p.entryId));
  if (t && p.fill) {
    const set: Record<string, unknown> = {};
    if (!t.partyName && p.fill.partyName) set.partyName = p.fill.partyName;
    if (!t.billNo && p.fill.billNo) set.billNo = p.fill.billNo;
    if (t.payMode === 'unknown' && p.fill.payMode && p.fill.payMode !== 'unknown') set.payMode = p.fill.payMode;
    if (!t.cardLast4 && p.fill.cardLast4) set.cardLast4 = p.fill.cardLast4;
    if (!t.narration && p.fill.narration) set.narration = p.fill.narration;
    if (!t.accountId && p.fill.accountId) set.accountId = p.fill.accountId;
    if (Object.keys(set).length) await tx.update(transactions).set(set).where(eq(transactions.id, p.entryId));
  }
  await tx.insert(auditLog).values({ firmId: p.firmId, actorUserId: p.actor ?? null, action: 'entry.proof_attach', entity: 'transaction', entityId: p.entryId, meta: { captureId: p.captureId, kind: p.kind } });
}

/** The new proof becomes the entry's primary proof (screenshot over bill, bill over text); the old one stays as extra. */
export async function promoteProof(
  tx: Tx,
  p: { firmId: string; entryId: string; captureId: string; kind: ProofKind; set: Partial<typeof transactions.$inferInsert>; actor?: string | null },
) {
  await tx.update(entryProofs).set({ isPrimary: false }).where(and(eq(entryProofs.transactionId, p.entryId), eq(entryProofs.isPrimary, true)));
  await tx.insert(entryProofs).values({ firmId: p.firmId, transactionId: p.entryId, captureId: p.captureId, kind: p.kind, isPrimary: true }).onConflictDoUpdate({ target: [entryProofs.transactionId, entryProofs.captureId], set: { isPrimary: true } });
  const [t] = await tx.select().from(transactions).where(eq(transactions.id, p.entryId));
  // Fields from the stronger proof win, but never erase what the weaker proof knew (party, bill no, card digits).
  const set: Record<string, unknown> = { ...p.set, captureId: p.captureId, source: p.kind === 'text' ? 'text' : p.kind };
  if (t) {
    for (const k of ['partyName', 'billNo', 'cardLast4', 'narration'] as const) if (set[k] == null && t[k] != null) delete set[k];
    // A typed message says who and what for in the client's own words: a proof that arrives later adds the facts
    // (amount, date, UTR, bank) but never replaces the party or narration the message gave.
    if (t.source === 'text') for (const k of ['partyName', 'narration'] as const) if (t[k] != null) delete set[k];
    // …nor what the message said it was for, the account it named or how it was paid, when the proof is silent.
    if (t.source === 'text') {
      const said = (t.extractionRaw as { caption?: unknown } | null)?.caption;
      const raw = set.extractionRaw as { caption?: unknown } | undefined;
      if (said && raw && !raw.caption) set.extractionRaw = { ...raw, caption: said };
      if (set.accountId == null && t.accountId) delete set.accountId;
      if (set.payMode === 'unknown' && t.payMode !== 'unknown') delete set.payMode;
    }
    if (t.accountSource === 'manual') delete set.accountId;
    // The new proof's values replace the entry's: a proof the rules would hold (a critical flag) cannot leave the
    // entry auto-approved on values nobody checked.
    const flags = (set.validationFlags as string[] | undefined) ?? [];
    if (t.reviewState === 'auto_approved' && flags.some((f) => FLAG_META[f as FlagCode]?.severity === 'critical')) set.reviewState = 'needs_review';
  }
  await tx.update(transactions).set(set).where(eq(transactions.id, p.entryId));
  await tx.insert(auditLog).values({ firmId: p.firmId, actorUserId: p.actor ?? null, action: 'entry.proof_promote', entity: 'transaction', entityId: p.entryId, meta: { captureId: p.captureId, kind: p.kind } });
}

/**
 * §7.4 debounced re-tally: only when the client has a statement covering that date. One job per client per minute
 * window (BullMQ ignores a second add with the same jobId), delayed 60 s so bursts of captures collapse into one run.
 */
/**
 * An entry that stops counting (rejected, or merged as a duplicate) must not keep its bank line "Matched": Statements
 * reads the line's state while Tally ignores the entry, so the two screens would disagree until the next tally run.
 * Frees the line (back to "Missing proof") and resets the entry's match. Returns whether a line was freed.
 */
export async function releaseBankLine(tx: Tx, firmId: string, entry: { id: string; bankLineId: string | null }) {
  if (!entry.bankLineId) return false;
  await tx
    .update(bankLines)
    .set({ matchState: 'unmatched', transactionId: null })
    .where(and(eq(bankLines.firmId, firmId), eq(bankLines.id, entry.bankLineId), eq(bankLines.transactionId, entry.id)));
  await tx
    .update(transactions)
    .set({ reconState: 'unreconciled', bankLineId: null, reconConfidence: null, accountSource: sql`case when ${transactions.accountSource} = 'bank_match' then 'auto'::account_source else ${transactions.accountSource} end` })
    .where(and(eq(transactions.firmId, firmId), eq(transactions.id, entry.id)));
  return true;
}

export type CashTransferKind = 'withdrawal' | 'deposit';

/**
 * Bank <-> Cash transfer: two approved manual entries sharing one transfer_id. Cash withdrawn = bank out + cash in;
 * cash deposited = cash out + bank in. With `bankLineId`, the bank side is matched to that statement line at once
 * (its amount, date and account come from the line).
 */
export async function addCashTransfer(
  tx: Tx,
  p: { firmId: string; userId: string; clientId: string; kind: CashTransferKind; bankAccountId?: string | null; amountPaise?: number | null; txnAt?: Date | null; note?: string | null; bankLineId?: string | null },
): Promise<{ transferId: string; bankEntryId: string; cashEntryId: string }> {
  let { bankAccountId, amountPaise, txnAt } = p;
  await lockClient(tx, p.clientId);
  let line: typeof bankLines.$inferSelect | undefined;
  if (p.bankLineId) {
    [line] = await tx.select().from(bankLines).where(and(eq(bankLines.firmId, p.firmId), eq(bankLines.id, p.bankLineId)));
    if (!line || !line.bankAccountId) throw new TransferError('Bank line not found');
    if (line.matchState === 'matched' && line.transactionId) throw new TransferError('This bank line already has a proof');
    const isOut = line.debitPaise > 0;
    if ((p.kind === 'withdrawal') !== isOut) throw new TransferError(p.kind === 'withdrawal' ? 'A cash withdrawal must be money out of the bank' : 'A cash deposit must be money into the bank');
    bankAccountId = line.bankAccountId;
    amountPaise = isOut ? line.debitPaise : line.creditPaise;
    txnAt = line.postedAt;
  }
  if (!bankAccountId) throw new TransferError('Pick the bank account');
  if (!amountPaise || amountPaise <= 0) throw new TransferError('Enter an amount above ₹0');
  if (!txnAt) throw new TransferError('Pick a date');
  const [bank] = await tx.select().from(bankAccounts).where(and(eq(bankAccounts.firmId, p.firmId), eq(bankAccounts.clientId, p.clientId), eq(bankAccounts.id, bankAccountId)));
  if (!bank || bank.kind !== 'bank') throw new TransferError('That bank account does not belong to this client');
  const cashId = await cashAccountId(tx, p.firmId, p.clientId);
  const transferId = randomUUID();
  const bankLabel = bank.nickname || `${bank.bankName}${bank.last4 ? ` XX${bank.last4}` : ''}`;
  const withdrawal = p.kind === 'withdrawal';
  const note = p.note?.trim() || null;
  const base = {
    firmId: p.firmId,
    clientId: p.clientId,
    clientGroupId: null,
    captureId: null,
    source: 'manual' as const,
    reviewState: 'approved' as const,
    reviewedBy: p.userId,
    reviewedAt: new Date(),
    amountPaise,
    txnAt,
    txnStatus: 'success' as const,
    accountSource: 'manual' as const,
    fieldConfidence: { amount: 1, txn_datetime: 1 },
    transferId,
  };
  // The transfer is what this bank line was: its own statement entry steps aside first (never in Books twice).
  if (line) await retireStatementEntry(tx, p.firmId, line.id);
  const bankEntryId = await insertEntry(
    tx,
    {
      ...base,
      direction: withdrawal ? 'outflow' : 'inflow',
      accountId: bank.id,
      payMode: 'unknown',
      partyName: 'Cash in hand',
      narration: [withdrawal ? 'Cash withdrawn from bank' : 'Cash deposited in bank', note].filter(Boolean).join(' · '),
      ...(line ? { reconState: 'manually_matched' as const, bankLineId: line.id, reconConfidence: 'manual' } : {}),
    },
    null,
  );
  const cashEntryId = await insertEntry(
    tx,
    {
      ...base,
      direction: withdrawal ? 'inflow' : 'outflow',
      accountId: cashId,
      payMode: 'cash',
      partyName: bankLabel,
      narration: [withdrawal ? 'Cash withdrawn from bank' : 'Cash deposited in bank', note].filter(Boolean).join(' · '),
    },
    null,
  );
  if (line) await tx.update(bankLines).set({ matchState: 'matched', transactionId: bankEntryId }).where(eq(bankLines.id, line.id));
  await tx.insert(auditLog).values({
    firmId: p.firmId,
    actorUserId: p.userId,
    action: 'entry.cash_transfer',
    entity: 'transaction',
    entityId: bankEntryId,
    meta: { kind: p.kind, transferId, bankEntryId, cashEntryId, bankAccountId: bank.id, amountPaise, bankLineId: line?.id ?? null },
  });
  if (!line) await scheduleRetally(tx, p.firmId, p.clientId, txnAt, 'cash transfer');
  return { transferId, bankEntryId, cashEntryId };
}

/** A user-facing transfer problem (the API answers 400 with the message). */
export class TransferError extends Error {}

/**
 * Ledger → Books: post the client's changed entries into its Books company shortly (after this transaction commits).
 * Changes within the same 15 seconds share one job.
 */
export async function scheduleBooksSync(firmId: string, clientId: string | null, reason: string) {
  if (!clientId) return;
  try {
    await enqueue('books-sync', { firmId, clientId, reason }, { jobId: `books-${clientId}-${Math.floor(Date.now() / 15_000)}`, delay: 15_000, attempts: 3, backoff: { type: 'exponential', delay: 10_000 } });
  } catch {
    // Redis down: the worker's sweep picks the entry up later.
  }
}

export async function scheduleRetally(tx: Tx, firmId: string, clientId: string | null, at: Date | null, reason: string) {
  if (!clientId) return false;
  // Every change to an entry passes through here, so the Books sync follows each one.
  await scheduleBooksSync(firmId, clientId, reason);
  const conds = [eq(bankStatements.firmId, firmId), eq(bankStatements.clientId, clientId), eq(bankStatements.parseStatus, 'parsed')];
  if (at) conds.push(lte(bankStatements.periodStart, new Date(at.getTime() + DAY)), gte(bankStatements.periodEnd, new Date(at.getTime() - DAY)));
  const [s] = await tx.select({ id: bankStatements.id }).from(bankStatements).where(and(...conds)).limit(1);
  if (!s) return false;
  await enqueue('reconcile', { firmId, clientId, reason }, { jobId: `tally-${clientId}-${Math.floor(Date.now() / 60_000)}`, delay: 60_000 });
  return true;
}

/** Moves a proof out of its entry into an entry of its own ("Split this proof into its own entry"). */
export async function splitProof(tx: Tx, p: { firmId: string; entryId: string; captureId: string; actor: string | null }): Promise<string> {
  const [t] = await tx.select().from(transactions).where(eq(transactions.id, p.entryId));
  const [proof] = await tx.select().from(entryProofs).where(and(eq(entryProofs.transactionId, p.entryId), eq(entryProofs.captureId, p.captureId)));
  if (!t || !proof) throw new Error('proof not found');
  const all = await tx.select().from(entryProofs).where(eq(entryProofs.transactionId, p.entryId));
  if (all.length < 2) throw new Error('an entry needs at least one proof');
  await tx.delete(entryProofs).where(eq(entryProofs.id, proof.id));
  if (proof.isPrimary) {
    const next = all.find((x) => x.id !== proof.id)!;
    await tx.update(entryProofs).set({ isPrimary: true }).where(eq(entryProofs.id, next.id));
    await tx.update(transactions).set({ captureId: next.captureId, source: next.kind }).where(eq(transactions.id, p.entryId));
  }
  const { id: _id, shortId: _s, createdAt: _c, updatedAt: _u, bankLineId: _b, ...rest } = t;
  void _id; void _s; void _c; void _u; void _b;
  const newId = await insertEntry(
    tx,
    { ...rest, captureId: p.captureId, source: proof.kind, reviewState: 'needs_review', reconState: 'unreconciled', duplicateOf: null, transferId: null, validationFlags: [], accountSource: rest.accountSource === 'manual' ? 'manual' : 'auto' },
    { captureId: p.captureId, kind: proof.kind },
  );
  await tx.insert(auditLog).values({ firmId: p.firmId, actorUserId: p.actor, action: 'entry.proof_split', entity: 'transaction', entityId: p.entryId, meta: { captureId: p.captureId, newEntryId: newId } });
  return newId;
}

