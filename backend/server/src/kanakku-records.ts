/**
 * Kanakku's records → Ledger entries (User login). One record is one entry, known by its id in kanakku_records: taken
 * once, followed when it changes, taken out when it is cancelled or deleted, and left alone once the user removed it.
 * Everything here runs inside the page's own transaction, under the client's entries lock.
 *
 * Never overwritten without asking: a voucher or entry a person changed, an entry the user had sent themselves (linked),
 * and anything in a closed year. Those become a question (User login → Questions).
 */
import { captionChecks, interpretCaption } from '@ledgerlens/core/caption';
import { customerName, documentEntry, expenseEntry, isAdvance, kanakkuHash, parseKanakku, paymentEntry, type KanakkuEntry, type KanakkuInvoice, type KanakkuNote, type KanakkuPayment, type KanakkuRecord } from '@ledgerlens/core/kanakku';
import { partiesAgree } from '@ledgerlens/core/proof-merge';
import { and, bankAccounts, bankLines, bankStatements, deBillAllocations, deCapturePostings, deCompanies, deFinancialYears, deGroups, deLedgers, deVoucherRevisions, deVouchers, entryProofs, eq, inArray, isNotNull, isNull, kanakkuRecords, lt, ne, notInArray, or, sql, transactionEdits, transactions, type KanakkuAnswers, type KanakkuQuestion, type Tx } from '@ledgerlens/db';
import { cashAccountId } from './bank-accounts';
import { attachProof, homeBankId, insertEntry, pickAccount, releaseBankLine, retireStatementEntry } from './books';

export interface KanakkuScope { firmId: string; clientId: string; businessId: string }
export type KanakkuRow = typeof kanakkuRecords.$inferSelect;
type Txn = typeof transactions.$inferSelect;
type LedgerRecord = Exclude<KanakkuRecord, { type: 'file' } | { type: 'deleted' }>;

/** Named on entries Kanakku itself took out, so they are told apart from ones the user removed. */
export const KANAKKU_ACTOR = 'kanakku';
const BOOKS_ACTOR = 'auto-books';
const DAY = 86_400_000;
const LIVE = notInArray(transactions.reviewState, ['rejected', 'duplicate']);
const istDay = (d: Date) => new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 10);
const plainNo = (s: string | null | undefined) => (s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^0+/, '');
const yearOf = (d: Date) => new Date(d.getTime() + 330 * 60_000 - 90 * DAY).getUTCFullYear();

const ofClient = (s: KanakkuScope) => and(eq(kanakkuRecords.firmId, s.firmId), eq(kanakkuRecords.clientId, s.clientId), eq(kanakkuRecords.businessId, s.businessId))!;
export async function kanakkuRow(tx: Tx, s: KanakkuScope, type: string, id: string): Promise<KanakkuRow | null> {
  const [r] = await tx.select().from(kanakkuRecords).where(and(ofClient(s), eq(kanakkuRecords.recordType, type), eq(kanakkuRecords.recordId, id)));
  return r ?? null;
}
type Save = Partial<Pick<KanakkuRow, 'hash' | 'transactionId' | 'captureId' | 'data' | 'question' | 'answers' | 'error'>> & { state: KanakkuRow['state'] };
export async function saveKanakku(tx: Tx, s: KanakkuScope, type: string, id: string, v: Save): Promise<void> {
  const set = { question: null, error: null, ...v, updatedAt: new Date() };
  await tx.insert(kanakkuRecords).values({ ...s, recordType: type, recordId: id, hash: '', data: {}, ...set })
    .onConflictDoUpdate({ target: [kanakkuRecords.clientId, kanakkuRecords.businessId, kanakkuRecords.recordType, kanakkuRecords.recordId], set });
}
const entryOf = async (tx: Tx, s: KanakkuScope, id: string | null): Promise<Txn | null> =>
  id ? (await tx.select().from(transactions).where(and(eq(transactions.firmId, s.firmId), eq(transactions.clientId, s.clientId), eq(transactions.id, id))))[0] ?? null : null;

/** A person corrected this entry or its voucher in Capnero, or posted it by hand. */
export async function changedByPerson(tx: Tx, t: Txn): Promise<boolean> {
  if (t.reviewedBy && t.reviewedBy !== KANAKKU_ACTOR) return true;
  const [e] = await tx.select({ id: transactionEdits.id }).from(transactionEdits).where(and(eq(transactionEdits.transactionId, t.id), isNotNull(transactionEdits.userId))).limit(1);
  if (e) return true;
  const ps = await tx.select({ auto: deCapturePostings.auto, voucherId: deCapturePostings.voucherId }).from(deCapturePostings).where(eq(deCapturePostings.transactionId, t.id));
  if (ps.some((p) => !p.auto)) return true;
  const ids = ps.flatMap((p) => p.voucherId ?? []);
  if (!ids.length) return false;
  const [r] = await tx.select({ id: deVoucherRevisions.id }).from(deVoucherRevisions)
    .where(and(inArray(deVoucherRevisions.voucherId, ids), sql`${deVoucherRevisions.actorUserId} is distinct from ${BOOKS_ACTOR}`, ne(deVoucherRevisions.action, 'bill_allocated'))).limit(1);
  return !!r;
}

/** Is one of these days in a year the user closed in Books? */
async function inClosedYear(tx: Tx, s: KanakkuScope, days: string[]): Promise<boolean> {
  const closed = await tx.select({ from: deFinancialYears.startDate, to: deFinancialYears.endDate }).from(deFinancialYears).innerJoin(deCompanies, eq(deCompanies.id, deFinancialYears.tallyCompanyId))
    .where(and(eq(deCompanies.firmId, s.firmId), eq(deCompanies.clientId, s.clientId), isNull(deCompanies.deletedAt), eq(deFinancialYears.closed, true)));
  return closed.some((y) => days.some((d) => y.from <= d && d <= y.to));
}

/** The customer as the books already know them: the party of the invoice itself, else one with the same GSTIN. */
async function partyOf(tx: Tx, s: KanakkuScope, r: KanakkuInvoice | KanakkuNote | KanakkuPayment): Promise<string | null> {
  const invoice = r.type === 'payment' ? (r.document.type === 'invoice' ? r.document.id : null) : r.type === 'credit_note' ? r.against?.id ?? null : null;
  if (invoice) {
    const t = await entryOf(tx, s, (await kanakkuRow(tx, s, 'invoice', invoice))?.transactionId ?? null);
    if (t?.partyName) return t.partyName;
  }
  const gstin = r.customer.gstin?.toUpperCase();
  if (gstin) {
    const [l] = await tx.select({ name: deLedgers.name }).from(deLedgers).innerJoin(deCompanies, eq(deCompanies.id, deLedgers.tallyCompanyId)).innerJoin(deGroups, eq(deGroups.id, deLedgers.groupId))
      .where(and(eq(deCompanies.firmId, s.firmId), eq(deCompanies.clientId, s.clientId), isNull(deCompanies.deletedAt), isNull(deLedgers.deletedAt), eq(deGroups.name, 'Sundry Debtors'), sql`upper(${deLedgers.gstin}) = ${gstin}`)).limit(1);
    if (l) return l.name;
    const [t] = await tx.select({ name: transactions.partyName }).from(transactions)
      .where(and(eq(transactions.firmId, s.firmId), eq(transactions.clientId, s.clientId), LIVE, eq(transactions.billKind, 'sale'), isNotNull(transactions.partyName), sql`upper(${transactions.billTax}->>'partyGstin') = ${gstin}`)).limit(1);
    if (t?.name) return t.name;
  }
  return customerName(r.customer);
}

async function entryFor(tx: Tx, s: KanakkuScope, r: LedgerRecord): Promise<KanakkuEntry> {
  if (r.type === 'expense') return expenseEntry(r);
  return { ...(r.type === 'payment' ? paymentEntry(r) : documentEntry(r)), partyName: await partyOf(tx, s, r) };
}

/** The account the money went through; 'ask' when the method says nothing and the business has more than one. */
async function accountFor(tx: Tx, s: KanakkuScope, e: KanakkuEntry, a: KanakkuAnswers): Promise<{ accountId: string | null; payMode: KanakkuEntry['payMode'] } | 'ask'> {
  if (e.billKind === 'sale' || e.billKind === 'sale_return') return { accountId: null, payMode: 'unknown' };
  if (e.payMode === 'cash') return { accountId: await cashAccountId(tx, s.firmId, s.clientId), payMode: 'cash' };
  if (e.payMode !== 'unknown') return { accountId: (await pickAccount(tx, s.firmId, s.clientId, { direction: e.direction, payMode: e.payMode })) ?? (await homeBankId(tx, s.firmId, s.clientId)), payMode: e.payMode };
  const own = await tx.select({ id: bankAccounts.id, kind: bankAccounts.kind }).from(bankAccounts).where(and(eq(bankAccounts.firmId, s.firmId), eq(bankAccounts.clientId, s.clientId), isNull(bankAccounts.archivedAt)));
  const one = own.find((x) => x.id === a.accountId) ?? (own.length === 1 ? own[0] : undefined);
  if (!one) return own.length ? 'ask' : { accountId: null, payMode: 'unknown' };
  return { accountId: one.id, payMode: one.kind === 'cash' ? 'cash' : 'unknown' };
}

const raw = (e: KanakkuEntry) => {
  if (!e.words) return { ...(e.purpose !== null ? { caption: { purpose: e.purpose } } : {}), ...(e.chequeNo ? { chequeNo: e.chequeNo } : {}) };
  // Read by the same rules as the caption of a payment's photo.
  const intent = interpretCaption(e.words, [], []);
  const said = intent ? captionChecks(intent, { amountPaise: e.amountPaise, direction: e.direction, parties: [e.partyName] }) : null;
  return { caption: { text: e.words, purpose: said?.purpose ?? null, ...(said?.acct ? { acct: said.acct } : {}) }, ...(e.chequeNo ? { chequeNo: e.chequeNo } : {}) };
};
const values = (e: KanakkuEntry) => ({
  amountPaise: e.amountPaise, txnAt: e.txnAt, direction: e.direction, partyName: e.partyName, payerName: e.direction === 'inflow' ? e.partyName : null, payeeName: e.direction === 'outflow' ? e.partyName : null,
  billKind: e.billKind, billNo: e.billNo, billTax: e.billTax, category: e.category, utr: e.utr, upiTxnId: e.upiTxnId, narration: e.narration, remarks: e.remarks, extractionRaw: raw(e) as Record<string, unknown>,
});

/** Two Kanakku payments may carry one bank reference (one transfer for two invoices): only the first holds it. */
async function freeUtr(tx: Tx, s: KanakkuScope, e: KanakkuEntry, own: string | null): Promise<KanakkuEntry> {
  if (!e.utr) return e;
  const [t] = await tx.select({ id: transactions.id }).from(transactions).where(and(eq(transactions.firmId, s.firmId), eq(transactions.utr, e.utr), LIVE, own ? ne(transactions.id, own) : undefined)).limit(1);
  return t ? { ...e, utr: null, remarks: [`Reference ${e.utr}`, e.remarks].filter(Boolean).join(' · ') } : e;
}

type Found = { link: Txn } | { ask: KanakkuQuestion } | null;
/** Live entries of the client no Kanakku record stands for yet. */
const unclaimed = (s: KanakkuScope) => and(eq(transactions.firmId, s.firmId), eq(transactions.clientId, s.clientId), LIVE, isNull(transactions.transferId),
  sql`not exists (select 1 from kanakku_records k where k.transaction_id = ${transactions.id})`)!;

/** Is this record in the books already, sent by the user as a photo, a file or a message? */
async function findSent(tx: Tx, s: KanakkuScope, e: KanakkuEntry, a: KanakkuAnswers): Promise<Found> {
  if (a.different) return null;
  if (e.billKind === 'sale' || e.billKind === 'sale_return') {
    const rows = await tx.select().from(transactions).where(and(unclaimed(s), eq(transactions.billKind, e.billKind)));
    const same = rows.filter((t) => plainNo(t.billNo) && plainNo(t.billNo) === plainNo(e.billNo) && (!t.txnAt || yearOf(t.txnAt) === yearOf(e.txnAt)));
    const hit = same.find((t) => t.amountPaise === e.amountPaise);
    if (hit) return { link: hit };
    if (same.length) return { ask: { kind: 'invoice_amount', entryIds: same.map((t) => t.id) } };
    // A sale told in a message, with no invoice number: the same one?
    const told = rows.filter((t) => !t.billNo && t.amountPaise === e.amountPaise && t.txnAt && Math.abs(t.txnAt.getTime() - e.txnAt.getTime()) <= 7 * DAY && partiesAgree(t.partyName, e.partyName));
    return told.length ? { ask: { kind: 'same', entryIds: told.map((t) => t.id) } } : null;
  }
  const rows = (await tx.select().from(transactions).where(and(unclaimed(s), ne(transactions.source, 'statement'), sql`coalesce(${transactions.billKind}, 'expense') = 'expense'`,
    or(eq(transactions.amountPaise, e.amountPaise), e.utr ? eq(transactions.utr, e.utr) : undefined))))
    .filter((t) => t.direction === 'unknown' || t.direction === e.direction);
  if (e.utr) {
    const hit = rows.find((t) => t.utr === e.utr);
    if (hit) return hit.amountPaise === e.amountPaise ? { link: hit } : { ask: { kind: 'same', entryIds: [hit.id] } };
  }
  const known = (m: string) => m !== 'unknown';
  const fits: Txn[] = [], doubt: Txn[] = [];
  for (const t of rows) {
    if (!t.txnAt || t.amountPaise !== e.amountPaise || (e.utr && t.utr) || (e.billNo && t.billNo && plainNo(e.billNo) !== plainNo(t.billNo))) continue;
    if (known(t.payMode) && known(e.payMode) && (t.payMode === 'cash') !== (e.payMode === 'cash')) continue;
    const gap = Math.abs(t.txnAt.getTime() - e.txnAt.getTime()) / DAY;
    const name = t.partyName ?? (t.direction === 'inflow' ? t.payerName : t.payeeName);
    if (gap <= 3.5 && partiesAgree(name, e.partyName)) fits.push(t);
    else if (gap > 1.5) continue;
    else if (!name || !e.partyName) (e.direction === 'inflow' ? fits : doubt).push(t);
    // A photo names whoever holds the bank account; two names typed or printed are two people.
    else if (t.source === 'screenshot') doubt.push(t);
  }
  if (fits.length === 1) return { link: fits[0]! };
  const ids = (fits.length ? fits : doubt).map((t) => t.id);
  return ids.length ? { ask: { kind: 'same', entryIds: ids } } : null;
}

/** The user had sent this one: their entry stays the entry, and learns what Kanakku knows (whose money, which invoice). */
async function link(tx: Tx, t: Txn, r: Pick<LedgerRecord, 'type'>, e: KanakkuEntry): Promise<void> {
  if (r.type !== 'payment' || t.billKind || (t.category && !t.category.startsWith('customer'))) return;
  const theirs = !!t.reviewedBy;
  await tx.update(transactions).set({
    partyName: theirs ? t.partyName ?? e.partyName : e.partyName ?? t.partyName, billNo: theirs ? t.billNo ?? e.billNo : e.billNo, category: theirs ? t.category ?? e.category : e.category, updatedAt: new Date(),
  }).where(eq(transactions.id, t.id));
}

/** Not in the books yet: linked to what the user sent, asked about, or a new entry. */
async function place(tx: Tx, s: KanakkuScope, r: LedgerRecord, row: KanakkuRow | null): Promise<void> {
  const answers = row?.answers ?? {}, base = { hash: kanakkuHash(r), data: r as unknown as Record<string, unknown>, transactionId: null };
  let e = await entryFor(tx, s, r);
  const found = await findSent(tx, s, e, answers);
  if (found && 'link' in found) {
    await link(tx, found.link, r, e);
    return saveKanakku(tx, s, r.type, r.id, { ...base, state: 'linked', transactionId: found.link.id });
  }
  if (found) return saveKanakku(tx, s, r.type, r.id, { ...base, state: 'waiting', question: found.ask });
  if (await inClosedYear(tx, s, [istDay(e.txnAt)])) return saveKanakku(tx, s, r.type, r.id, { ...base, state: 'waiting', question: { kind: 'locked' } });
  const at = await accountFor(tx, s, e, answers);
  if (at === 'ask') return saveKanakku(tx, s, r.type, r.id, { ...base, state: 'waiting', question: { kind: 'account' } });
  e = await freeUtr(tx, s, e, null);
  const id = await insertEntry(tx, {
    firmId: s.firmId, clientId: s.clientId, clientGroupId: null, captureId: null, source: 'kanakku', reviewState: 'auto_approved', txnStatus: 'success', provider: 'other', overallConfidence: 1,
    ...values(e), payMode: at.payMode, accountId: at.accountId, accountSource: answers.accountId ? 'manual' : 'auto', valueSources: { amount: 'kanakku', date: 'kanakku' } as never,
  }, null);
  const made = await entryOf(tx, s, id);
  // Another record of the very same invoice (the same number and amount from another business of the user).
  if (made?.reviewState === 'duplicate') throw new Error('This invoice number is in the books already');
  await saveKanakku(tx, s, r.type, r.id, { ...base, state: 'taken', transactionId: id, answers });
}

/** Writes the record over its entry; Books corrects the voucher at its next sync. */
export async function overwriteEntry(tx: Tx, s: KanakkuScope, r: LedgerRecord, row: KanakkuRow, t: Txn): Promise<void> {
  const base = { hash: kanakkuHash(r), data: r as unknown as Record<string, unknown>, transactionId: t.id };
  let e = await entryFor(tx, s, r);
  const at = await accountFor(tx, s, e, row.answers);
  if (at === 'ask') return saveKanakku(tx, s, r.type, r.id, { ...base, state: row.state, question: { kind: 'account' } });
  e = await freeUtr(tx, s, e, t.id);
  const moved = t.amountPaise !== e.amountPaise || !t.txnAt || istDay(t.txnAt) !== istDay(e.txnAt) || t.direction !== e.direction || t.payMode !== at.payMode || t.utr !== e.utr;
  // Other money than the bank line it was matched to: the line is free again and matched afresh.
  if (moved && t.bankLineId) await releaseBankLine(tx, s.firmId, t);
  await tx.update(transactions).set({
    ...values(e), payMode: at.payMode, reviewState: 'auto_approved', reviewedBy: null, reviewedAt: null,
    ...(moved ? { accountId: at.accountId, accountSource: row.answers.accountId ? 'manual' as const : 'auto' as const } : {}), updatedAt: new Date(),
  }).where(eq(transactions.id, t.id));
  await saveKanakku(tx, s, r.type, r.id, { ...base, state: 'taken' });
}

async function change(tx: Tx, s: KanakkuScope, r: LedgerRecord, row: KanakkuRow): Promise<void> {
  const base = { hash: kanakkuHash(r), data: r as unknown as Record<string, unknown>, transactionId: row.transactionId };
  const t = await entryOf(tx, s, row.transactionId);
  if (!t || (t.reviewState === 'rejected' && t.reviewedBy !== KANAKKU_ACTOR)) return saveKanakku(tx, s, r.type, r.id, { ...base, state: 'removed_by_user' });
  const e = await entryFor(tx, s, r);
  if (row.state === 'linked') {
    if (t.amountPaise !== e.amountPaise) return saveKanakku(tx, s, r.type, r.id, { ...base, state: 'linked', question: { kind: 'linked_changed' } });
    await link(tx, t, r, e);
    return saveKanakku(tx, s, r.type, r.id, { ...base, state: 'linked' });
  }
  if (await inClosedYear(tx, s, [istDay(e.txnAt), ...(t.txnAt ? [istDay(t.txnAt)] : [])])) return saveKanakku(tx, s, r.type, r.id, { ...base, state: 'taken', question: { kind: 'locked' } });
  if (await changedByPerson(tx, t)) return saveKanakku(tx, s, r.type, r.id, { ...base, state: 'taken', question: { kind: 'changed' } });
  if (r.type === 'payment' && t.category === 'customer_advance' && !isAdvance(r) && t.amountPaise === e.amountPaise && await advanceUsed(tx, t)) return saveKanakku(tx, s, r.type, r.id, { ...base, state: 'taken' });
  await overwriteEntry(tx, s, r, row, t);
}

/** Books has set this advance against an invoice of the customer already: it is settled as it stands. */
async function advanceUsed(tx: Tx, t: Txn): Promise<boolean> {
  const [a] = await tx.select({ id: deBillAllocations.id }).from(deBillAllocations).innerJoin(deVouchers, eq(deVouchers.id, deBillAllocations.voucherId))
    .where(and(eq(deBillAllocations.firmId, t.firmId), eq(deBillAllocations.method, 'against'), eq(deBillAllocations.billRef, `ADV-${t.shortId}`), eq(deVouchers.status, 'active'), isNull(deVouchers.deletedAt))).limit(1);
  return !!a;
}

/** Takes the entry out of the Ledger; Books cancels its voucher at its next sync, and its bank line is open again. */
export async function withdrawEntry(tx: Tx, s: KanakkuScope, t: Txn): Promise<void> {
  await releaseBankLine(tx, s.firmId, t);
  await tx.update(transactions).set({ reviewState: 'rejected', reviewedBy: KANAKKU_ACTOR, reviewedAt: new Date(), updatedAt: new Date() }).where(eq(transactions.id, t.id));
}

/** Cancelled or deleted in Kanakku. */
async function cancel(tx: Tx, s: KanakkuScope, type: string, id: string, row: KanakkuRow | null, v: { hash: string; data?: Record<string, unknown> }): Promise<void> {
  const base = { ...v, transactionId: row?.transactionId ?? null };
  const t = await entryOf(tx, s, row?.transactionId ?? null);
  if (!row || !t || t.reviewState === 'rejected') return saveKanakku(tx, s, type, id, { ...base, state: 'cancelled' });
  if (row.state === 'linked') return saveKanakku(tx, s, type, id, { ...base, state: 'linked', question: { kind: 'cancel_linked' } });
  if (t.txnAt && await inClosedYear(tx, s, [istDay(t.txnAt)])) return saveKanakku(tx, s, type, id, { ...base, state: 'taken', question: { kind: 'locked' } });
  if (await changedByPerson(tx, t)) return saveKanakku(tx, s, type, id, { ...base, state: 'taken', question: { kind: 'cancel_changed' } });
  await withdrawEntry(tx, s, t);
  await saveKanakku(tx, s, type, id, { ...base, state: 'cancelled' });
}

/** "Marked paid" in Kanakku with no payment entered: the user is asked when and how; their answer is an entry of its own. */
async function paidWithoutRecord(tx: Tx, s: KanakkuScope, r: KanakkuInvoice): Promise<void> {
  const p = await kanakkuRow(tx, s, 'invoice_paid', r.id), want = r.status === 'issued' && r.paidWithoutRecord;
  if (p?.state === 'removed_by_user') return;
  if (p?.state === 'taken' || p?.state === 'linked') {
    const t = await entryOf(tx, s, p.transactionId);
    if (t && p.state === 'taken' && r.status === 'cancelled' && t.reviewState !== 'rejected' && t.billNo) await tx.update(transactions).set({ billNo: null, category: 'customer_advance', narration: 'Advance received', updatedAt: new Date() }).where(eq(transactions.id, t.id));
    return;
  }
  if (want && p?.state !== 'waiting') await saveKanakku(tx, s, 'invoice_paid', r.id, { state: 'waiting', question: { kind: 'paid' } });
  if (!want && p?.state === 'waiting') await saveKanakku(tx, s, 'invoice_paid', r.id, { state: 'cancelled' });
}

/** Payments and notes that came before their invoice, or before the user's own copy of it was found: the same customer. */
async function sameCustomer(tx: Tx, s: KanakkuScope, invoiceId: string): Promise<void> {
  const inv = await entryOf(tx, s, (await kanakkuRow(tx, s, 'invoice', invoiceId))?.transactionId ?? null);
  if (!inv?.partyName) return;
  const rows = await tx.select({ t: transactions }).from(kanakkuRecords).innerJoin(transactions, eq(transactions.id, kanakkuRecords.transactionId))
    .where(and(ofClient(s), eq(kanakkuRecords.state, 'taken'), LIVE, sql`${transactions.partyName} is distinct from ${inv.partyName}`,
      sql`((${kanakkuRecords.recordType} = 'payment' and ${kanakkuRecords.data}->'document'->>'type' = 'invoice' and ${kanakkuRecords.data}->'document'->>'id' = ${invoiceId}) or (${kanakkuRecords.recordType} = 'credit_note' and ${kanakkuRecords.data}->'against'->>'id' = ${invoiceId}))`));
  for (const { t } of rows) if (!(await changedByPerson(tx, t))) await tx.update(transactions).set({ partyName: inv.partyName, updatedAt: new Date() }).where(eq(transactions.id, t.id));
}

/** One record of a page. Sent again unchanged: nothing happens. Returns whether anything did. */
export async function applyKanakku(tx: Tx, s: KanakkuScope, r: KanakkuRecord, again = false): Promise<boolean> {
  if (r.type === 'deleted') {
    if (r.of.type !== 'payment' && r.of.type !== 'expense') return false;
    const row = await kanakkuRow(tx, s, r.of.type, r.of.id);
    if (row && ((row.hash === 'deleted' && !again) || row.state === 'removed_by_user')) return false;
    await cancel(tx, s, r.of.type, r.of.id, row, { hash: 'deleted' });
    return true;
  }
  const hash = kanakkuHash(r), row = await kanakkuRow(tx, s, r.type, r.id);
  if (row && row.hash === hash && row.state !== 'failed' && !again) return false;
  const data = r as unknown as Record<string, unknown>;
  if (row?.state === 'removed_by_user') { await saveKanakku(tx, s, r.type, r.id, { hash, data, transactionId: row.transactionId, captureId: row.captureId, state: 'removed_by_user' }); return false; }
  if (r.type === 'file') {
    // The bytes are fetched after the page is saved (see kanakku-sync). A file already taken stays as it was taken.
    if (row?.state === 'taken') await saveKanakku(tx, s, 'file', r.id, { hash, data, state: 'taken' });
    else await saveKanakku(tx, s, 'file', r.id, { hash, data, state: 'waiting' });
    return true;
  }
  if (r.type === 'payment' && !isAdvance(r)) {
    // The money the user told us about when asked how the invoice was paid is this payment: corrected, never added to.
    const p = await kanakkuRow(tx, s, 'invoice_paid', r.document.id);
    if (p?.state === 'waiting') await saveKanakku(tx, s, 'invoice_paid', r.document.id, { state: 'cancelled' });
    // (An entry the user had sent is found again below, as this payment's.)
    if (p?.state === 'linked' && !row) await saveKanakku(tx, s, 'invoice_paid', r.document.id, { state: 'cancelled', transactionId: null });
    if (p?.state === 'taken' && p.transactionId && !row) {
      await saveKanakku(tx, s, 'invoice_paid', r.document.id, { state: 'cancelled', transactionId: null });
      await saveKanakku(tx, s, 'payment', r.id, { hash: '', data, state: 'taken', transactionId: p.transactionId });
      await change(tx, s, r, (await kanakkuRow(tx, s, 'payment', r.id))!);
      return true;
    }
  }
  const has = !!row?.transactionId && row.state !== 'waiting';
  if ((r.type === 'invoice' || r.type === 'credit_note') && r.status === 'cancelled') await cancel(tx, s, r.type, r.id, row, { hash, data });
  else if (has) await change(tx, s, r, row!);
  else await place(tx, s, r, row);
  if (r.type === 'invoice') {
    await paidWithoutRecord(tx, s, r);
    await sameCustomer(tx, s, r.id);
  }
  return true;
}

const NAMES: Record<string, string> = { invoice: 'Invoice', credit_note: 'Credit note', payment: 'Payment', expense: 'Expense', file: 'File' };
/** A page's records, one by one: a bad one is written down with its reason and the rest go on. */
export async function applyPage(tx: Tx, s: KanakkuScope, records: unknown[]): Promise<{ changed: number; failed: number }> {
  const out = { changed: 0, failed: 0 };
  for (const sent of records) {
    const p = parseKanakku(sent);
    if ('unknown' in p) continue;
    const bad = async (type: string, id: string, data: Record<string, unknown>, error: string) => {
      out.failed++;
      const had = await kanakkuRow(tx, s, type, id);
      if (had?.state === 'removed_by_user') return;
      // An entry already made from it stays as it is, with the problem told.
      if (had?.transactionId || had?.captureId) await tx.update(kanakkuRecords).set({ error }).where(eq(kanakkuRecords.id, had.id));
      else await saveKanakku(tx, s, type, id, { state: 'failed', data, error });
    };
    if ('bad' in p) { if (p.bad.type !== 'deleted') await bad(p.bad.type, p.bad.id, {}, `${NAMES[p.bad.type]} ${p.bad.id} from Kanakku could not be read`); continue; }
    const r = p.record;
    try {
      if (await tx.transaction((sp) => applyKanakku(sp as unknown as Tx, s, r))) out.changed++;
    } catch (e) {
      const no = r.type === 'invoice' || r.type === 'credit_note' ? r.number : r.id, [type, id] = r.type === 'deleted' ? [r.of.type, r.of.id] : [r.type, r.id];
      const why = /number is in the books already/.test((e as Error).message) ? (e as Error).message : 'It could not be put in your books';
      await bad(type, id, r as unknown as Record<string, unknown>, `${NAMES[type] ?? 'Record'} ${no}: ${why}`);
    }
  }
  return out;
}

/** Records that failed before are tried again from what was sent then. */
export async function retryFailed(tx: Tx, s: KanakkuScope): Promise<number> {
  const rows = await tx.select().from(kanakkuRecords).where(and(ofClient(s), eq(kanakkuRecords.state, 'failed'), ne(kanakkuRecords.recordType, 'file'))).limit(100);
  return (await applyPage(tx, s, rows.map((r) => r.data).filter((d) => d.type))).changed;
}

/** The records behind entries or files about to be deleted (their ids, as deleting empties the links). */
export const kanakkuBehind = async (tx: Tx, clientId: string, entryIds: string[], captureIds: string[]): Promise<string[]> => {
  const which = or(entryIds.length ? inArray(kanakkuRecords.transactionId, entryIds) : undefined, captureIds.length ? inArray(kanakkuRecords.captureId, captureIds) : undefined);
  return which ? (await tx.select({ id: kanakkuRecords.id }).from(kanakkuRecords).where(and(eq(kanakkuRecords.clientId, clientId), which))).map((r) => r.id) : [];
};

/** The user deletes these entries or files: later fetches leave their records out. Call before they are deleted. */
export async function forgetKanakku(tx: Tx, clientId: string, what: { entryIds?: string[]; captureIds?: string[]; recordIds?: string[] } | 'all'): Promise<void> {
  const which = what === 'all' ? undefined : or(
    what.recordIds?.length ? inArray(kanakkuRecords.id, what.recordIds) : undefined,
    what.entryIds?.length ? inArray(kanakkuRecords.transactionId, what.entryIds) : undefined,
    what.captureIds?.length ? inArray(kanakkuRecords.captureId, what.captureIds) : undefined);
  if (what !== 'all' && !which) return;
  await tx.update(kanakkuRecords).set({ state: 'removed_by_user', question: null, error: null, updatedAt: new Date() }).where(and(eq(kanakkuRecords.clientId, clientId), which));
}

/** The entry a question would replace or take out: its voucher in Books has to go first (see the User login's answers). */
export function replacedBy(row: KanakkuRow, choice: string): string | null {
  if (choice !== 'kanakku' && choice !== 'remove') return null;
  return row.transactionId ?? row.question?.entryIds?.[0] ?? null;
}

/**
 * The user's answer to a question about one record. Choices: kanakku (its figures are right), mine (keep what is in the
 * books), remove, same:<entry> (one already in the books), different, account:<id>, again, leave.
 */
export async function answerRecord(tx: Tx, s: KanakkuScope, row: KanakkuRow, choice: string, actorUserId: string): Promise<'ok' | 'gone'> {
  const q = row.question, [what, arg] = choice.split(':') as [string, string | undefined];
  if (!q) return 'gone';
  const save = (v: Save) => saveKanakku(tx, s, row.recordType, row.recordId, v);
  const once = async (answers: KanakkuAnswers, v: Partial<Save> = {}) => {
    await save({ state: row.state, answers: { ...row.answers, ...answers }, ...v });
    const p = row.hash === 'deleted' ? { type: 'deleted', id: `${row.recordType}:${row.recordId}`, of: { type: row.recordType, id: row.recordId } } : row.data, got = parseKanakku(p);
    if (!('record' in got)) return 'gone' as const;
    await applyKanakku(tx, s, got.record, true);
    return 'ok' as const;
  };
  const mine = q.entryIds ?? [], t = await entryOf(tx, s, row.transactionId ?? mine[0] ?? null);

  if (what === 'account' && q.kind === 'account' && arg) return once({ accountId: arg });
  if (what === 'different' && q.kind === 'same') return once({ different: true });
  if (what === 'again' && q.kind === 'locked') return once({});
  if (what === 'leave' && q.kind === 'locked') { await save({ state: row.transactionId ? row.state : 'removed_by_user' }); return 'ok'; }
  const linked = what === 'same' && q.kind === 'same' ? mine.find((x) => x === arg) : what === 'mine' && q.kind === 'invoice_amount' ? mine[0] : undefined;
  if (linked) {
    const e = await entryOf(tx, s, linked), got = parseKanakku(row.data);
    if (!e || ['rejected', 'duplicate'].includes(e.reviewState) || !('record' in got) || got.record.type === 'file' || got.record.type === 'deleted') return once({}); // it is gone: looked at afresh
    if (q.kind === 'same') await link(tx, e, got.record, await entryFor(tx, s, got.record));
    await save({ state: 'linked', transactionId: linked });
    return 'ok';
  }
  if (what === 'mine' && ['changed', 'linked_changed', 'cancel_changed', 'cancel_linked'].includes(q.kind)) { await save({ state: row.state }); return 'ok'; }
  if (what === 'remove' && (q.kind === 'cancel_changed' || q.kind === 'cancel_linked')) {
    if (t && t.reviewState !== 'rejected') await withdrawEntry(tx, s, t);
    await save({ state: 'cancelled' });
    return 'ok';
  }
  if (what === 'kanakku' && ['changed', 'linked_changed', 'invoice_amount'].includes(q.kind)) {
    // A fresh entry with Kanakku's figures takes the place of the old one, and keeps its photos.
    if (t && t.reviewState !== 'rejected') await withdrawEntry(tx, s, t);
    const r = await once({ different: true }, { state: 'waiting', transactionId: null });
    const now = await kanakkuRow(tx, s, row.recordType, row.recordId);
    if (t && now?.transactionId) {
      const proofs = await tx.select().from(entryProofs).where(eq(entryProofs.transactionId, t.id));
      for (const p of proofs) await attachProof(tx, { firmId: s.firmId, entryId: now.transactionId, captureId: p.captureId, kind: p.kind, actor: actorUserId });
    }
    return r;
  }
  return 'gone';
}

/** "When and how was it paid?": the user's answer about an invoice marked paid with no payment entered in Kanakku. */
export async function answerPaid(tx: Tx, s: KanakkuScope, row: KanakkuRow, a: { date: string; amountPaise: number; accountId: string | null }): Promise<'ok' | 'closed' | 'account' | 'gone'> {
  const got = parseKanakku((await kanakkuRow(tx, s, 'invoice', row.recordId))?.data);
  if (row.state !== 'waiting' || !('record' in got) || got.record.type !== 'invoice') return 'gone';
  const inv = got.record;
  if (await inClosedYear(tx, s, [a.date])) return 'closed';
  const pay: KanakkuPayment = { type: 'payment', id: inv.id, date: a.date, amountPaise: a.amountPaise, method: 'other', reference: null, note: null, receiptNumber: null, customer: inv.customer, document: { type: 'invoice', id: inv.id, number: inv.number, status: 'issued' } };
  const e: KanakkuEntry = { ...paymentEntry(pay), partyName: await partyOf(tx, s, pay), narration: `Received for invoice ${inv.number}` };
  // null: into a bank that is not in the books yet (its statement tells which, as for any payment).
  const at = a.accountId ? await accountFor(tx, s, e, { accountId: a.accountId }) : { accountId: null, payMode: 'bank_transfer' as const };
  if (at === 'ask' || at.accountId !== a.accountId) return 'account';
  const found = await findSent(tx, s, { ...e, payMode: at.payMode }, {});
  if (found && 'link' in found) {
    await link(tx, found.link, pay, e);
    await saveKanakku(tx, s, 'invoice_paid', row.recordId, { state: 'linked', transactionId: found.link.id });
    return 'ok';
  }
  const id = await insertEntry(tx, {
    firmId: s.firmId, clientId: s.clientId, clientGroupId: null, captureId: null, source: 'kanakku', reviewState: 'auto_approved', txnStatus: 'success', provider: 'other', overallConfidence: 1,
    ...values(e), payMode: at.payMode, accountId: at.accountId, accountSource: at.accountId ? 'manual' : 'auto', valueSources: { amount: 'kanakku', date: 'kanakku' } as never,
  }, null);
  await saveKanakku(tx, s, 'invoice_paid', row.recordId, { state: 'taken', transactionId: id });
  return 'ok';
}

type LineRow = { row: KanakkuRow; t: Txn; lines: (typeof bankLines.$inferSelect)[] };
/**
 * Kanakku's payments that could be one of several lines on the bank statement: the matching never guesses, so the user
 * says which. Only once the matching has had its time (it runs within a minute of new data).
 */
export async function linesInDoubt(tx: Tx, firmId: string, clientId: string, waitMs = 3 * 60_000): Promise<LineRow[]> {
  const rows = await tx.select({ row: kanakkuRecords, t: transactions }).from(kanakkuRecords).innerJoin(transactions, eq(transactions.id, kanakkuRecords.transactionId))
    .where(and(eq(kanakkuRecords.firmId, firmId), eq(kanakkuRecords.clientId, clientId), inArray(kanakkuRecords.state, ['taken', 'linked']), inArray(kanakkuRecords.recordType, ['payment', 'expense', 'invoice_paid']), isNull(kanakkuRecords.question),
      LIVE, isNull(transactions.bankLineId), ne(transactions.payMode, 'cash'), lt(transactions.updatedAt, new Date(Date.now() - waitMs)), sql`${kanakkuRecords.answers}->>'noLine' is null`)).limit(200);
  if (!rows.length) return [];
  const open = await tx.select({ l: bankLines }).from(bankLines).innerJoin(bankStatements, eq(bankStatements.id, bankLines.statementId))
    .where(and(eq(bankLines.firmId, firmId), eq(bankStatements.clientId, clientId), eq(bankLines.matchState, 'unmatched'), lt(bankStatements.updatedAt, new Date(Date.now() - waitMs))));
  return rows.flatMap(({ row, t }) => {
    const lines = open.map((o) => o.l).filter((l) => Number(t.direction === 'inflow' ? l.creditPaise : l.debitPaise) === t.amountPaise && l.postedAt && t.txnAt && Math.abs(l.postedAt.getTime() - t.txnAt.getTime()) <= 3.5 * DAY);
    return lines.length ? [{ row, t, lines }] : [];
  });
}

/** The user picked the bank line of this payment, or said none of them is. */
export async function answerLine(tx: Tx, firmId: string, d: LineRow, lineId: string | null): Promise<boolean> {
  if (!lineId) {
    await tx.update(kanakkuRecords).set({ answers: { ...d.row.answers, noLine: true }, updatedAt: new Date() }).where(eq(kanakkuRecords.id, d.row.id));
    return true;
  }
  const line = d.lines.find((l) => l.id === lineId);
  if (!line) return false;
  await retireStatementEntry(tx, firmId, line.id, d.t.id);
  await tx.update(transactions).set({ reconState: 'manually_matched', bankLineId: line.id, reconConfidence: 'manual', reconNote: null, ...(line.bankAccountId && d.t.accountSource !== 'manual' ? { accountId: line.bankAccountId, accountSource: 'bank_match' as const } : {}), updatedAt: new Date() }).where(eq(transactions.id, d.t.id));
  await tx.update(bankLines).set({ matchState: 'matched', transactionId: d.t.id }).where(eq(bankLines.id, line.id));
  return true;
}
