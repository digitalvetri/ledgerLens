/**
 * Ledger → Books, on its own. Every entry that is in a client's Ledger (auto-approved by the AI, or approved in
 * Review) is posted into that client's AuditOS Books company the same way a person would with "Copy to Books":
 * the ledgers file is validated and imported first, then the voucher is validated and imported.
 *
 * - No Books company for the client yet: one is created (named after the client, books from the start of the
 *   financial year of its oldest entry). A financial year an entry needs is created when missing.
 * - Each entry is posted once: de_capture_postings links it to its voucher (auto = true) with a fingerprint of the
 *   voucher it built. An entry edited afterwards (amount, party, date, account…) gets its old voucher cancelled and a
 *   new one posted; an entry that leaves the Ledger (rejected, sent back to Review, marked duplicate) gets its voucher
 *   cancelled. A bank ↔ cash transfer is one Contra for both sides.
 * - Already in the books (e.g. imported earlier by hand): linked to that voucher, not posted twice.
 * - A voucher the import refuses (date before the books begin, a closed year…): nothing is posted, the posting is
 *   kept as 'failed' with the reason and tried again on the next change or sweep.
 * - Entries a person posted from Data entry (auto = false) are left alone. clients.books_auto_post = false stops it.
 *
 * Runs in the worker (books-sync queue, one at a time), never inside a web request. Each voucher is its own
 * transaction, so one bad entry never blocks the rest.
 */
import { explainedIn } from './bankLineExplained';
import { createHash } from 'node:crypto';
import {
  and,
  asc,
  bankAccounts,
  bankLines,
  auditLog,
  bankStatements,
  captures,
  clients,
  deCapturePostings,
  deCompanies,
  deFinancialYears,
  deGroups,
  deLedgers,
  deVouchers,
  eq,
  inArray,
  isNotNull,
  isNull,
  sql,
  transactionEdits,
  transactions,
  withFirm,
  type Tx,
} from '@ledgerlens/db';
import { accountLabel, logger } from '@ledgerlens/server';
import type { BookEntry, ProofKind } from '@ledgerlens/core/books-model';
import type { AccountingIntent } from '@ledgerlens/core/caption-accounting';
import { badDebtRecovered, messagePosting, type BankAccountRef } from './messageVouchers';
import { applyAccountingRules, partiesNamed, type Ruled } from './accountingRules';
import { paidByPayroll } from './payrollSettle';
import { reverseChargeTax } from './reverseCharge';
import { ledgerBalances, openingDifference } from './engine/balances';
import { DOUBTS } from '../../ledger/server/doubts';
import { isValidGstin } from '../../tools/server/lib/identifiers';
import { itcVerdict, withCredit, withoutCredit } from './itcEligibility';
import { billOf, expenseTaxOf, buildAuditosRows, learnFromLines, LEDGER_COLUMNS, partiesOf, rowsToObjects, VOUCHER_COLUMNS, type AuditosRows, type KnownParty } from '../../ledger/ui/auditos-export';
import { alive, currentCtx, lockSequence, prisma, rawTx, runWithDb } from './lib/prisma';
import type { Session } from './lib/auth';
import { ApiError } from './lib/http';
import { BookkeepingCompanyService } from './services/BookkeepingCompanyService';
import { BookkeepingDataService, findImportedVoucher } from './services/BookkeepingDataService';
import { BookkeepingBootstrapService } from './services/BookkeepingBootstrapService';
import { BookkeepingFinancialYearService } from './services/BookkeepingFinancialYearService';
import { BookkeepingLedgerService } from './services/BookkeepingLedgerService';
import { cancelVoucher, restoreVoucher } from './engine/posting';
import { paymentsOfBills } from './newPurchase';
import { needsDirection } from './byDirection';
import { buying, plainBuying } from './buyWords';
import { BILLS_JOIN, settleKnownLines } from './lineSettlement';
import { alignPartySides } from './partySides';
import { onlyQuantities, saleMeaning } from './saleMeaning';
import { goodsUsed, purchasePurpose } from './purchasePurpose';

/** Who the vouchers, ledgers and revisions name as their author. */
export const AUTO_BOOKS_ACTOR = 'auto-books';
/** Marks a remark the asset register wrote: the cost and depreciation it prints for an asset that was sold. */
export const FROM_REGISTER = '(asset register)';

export interface BooksSyncResult {
  state: 'off' | 'nothing' | 'synced';
  companyId?: string;
  createdCompany?: boolean;
  /** sent to Review with a question */
  held?: number; bankLines?: number;
  posted: number;
  linked: number;
  failed: number;
  cancelled: number;
}

const istDay = (d: Date) => new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 10);

/** The financial year (fyBeginMonth = 4 → April–March) a date falls in. */
export function fyFor(date: string, fyBeginMonth = 4): { label: string; startDate: string; endDate: string } {
  const [y, m] = date.split('-').map(Number) as [number, number];
  const start = m >= fyBeginMonth ? y : y - 1;
  const endMonth = fyBeginMonth === 1 ? 12 : fyBeginMonth - 1;
  const endYear = fyBeginMonth === 1 ? start : start + 1;
  const lastDay = new Date(Date.UTC(endYear, endMonth, 0)).getUTCDate();
  return {
    label: fyBeginMonth === 1 ? String(start) : `${start}-${String(start + 1).slice(-2)}`,
    startDate: `${start}-${String(fyBeginMonth).padStart(2, '0')}-01`,
    endDate: `${endYear}-${String(endMonth).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`,
  };
}

/** The client's Ledger entries, as the Ledger page has them (approved / auto-approved; failed payments left out). */
/** transactions.category values a payment record sets (Client Documents → payment / advance lists). */
export const PAY_FOR = new Set(['customer', 'supplier', 'customer_advance', 'supplier_advance']);
/** Where a bank payment matched to a tax challan posts (transactions.category names the tax). */
/** A bank payment found to clear a liability the books opened with (see worker opening-settle): "opening:<ledger>". */
export const OPENING_PAID = 'opening:';
export const TAX_LEDGERS: Record<string, { name: string; under: string }> = {
  tax_gst: { name: 'GST Payable', under: 'Duties & Taxes' },
  tax_tds: { name: 'TDS Payable', under: 'Duties & Taxes' },
  tax_advance: { name: 'Advance Income Tax', under: 'Current Assets' },
  tax_self: { name: 'Income Tax Paid', under: 'Current Assets' },
  tax_pf: { name: 'PF Payable', under: 'Duties & Taxes' },
  tax_esi: { name: 'ESI Payable', under: 'Duties & Taxes' },
  tax_pt: { name: 'Professional Tax Payable', under: 'Duties & Taxes' },
  tax_other: { name: 'Taxes Paid', under: 'Duties & Taxes' },
};

async function ledgerEntries(tx: Tx, firmId: string, clientId: string) {
  const accts = await tx.select().from(bankAccounts).where(and(eq(bankAccounts.firmId, firmId), eq(bankAccounts.clientId, clientId)));
  const cashId = accts.find((a) => a.kind === 'cash')?.id ?? null;
  const kindOf = new Map(accts.map((a) => [a.id, a.kind]));
  const labels = new Map(accts.map((a) => [a.id, accountLabel(a)]));
  const last4s = new Map(accts.map((a) => [a.id, a.last4]));
  const rows = await tx
    .select({
      id: transactions.id,
      shortId: transactions.shortId,
      txnAt: transactions.txnAt,
      amountPaise: transactions.amountPaise,
      direction: transactions.direction,
      partyName: sql<string | null>`coalesce(${transactions.partyName}, case when ${transactions.direction} = 'inflow' then ${transactions.payerName} else ${transactions.payeeName} end)`,
      narration: sql<string | null>`coalesce(${transactions.narration}, ${transactions.remarks})`,
      accountId: transactions.accountId,
      payMode: transactions.payMode,
      source: transactions.source,
      groupId: transactions.clientGroupId,
      utr: transactions.utr,
      transferId: transactions.transferId,
      // A cash book row's particulars stand where a WhatsApp caption would (they name the head / ledger); a document's
      // upload description stands there too.
      caption: sql<string | null>`case when ${transactions.source} = 'kanakku' then ${transactions.extractionRaw}->'caption'->>'text' when ${transactions.category} in ('cash_book', 'cash_book_ledger') then nullif(trim(${transactions.remarks}), '') else coalesce((select nullif(trim(c.caption), '') from captures c where c.id = "transactions"."capture_id"), (select nullif(trim(d.description), '') from client_documents d where d.id = "transactions"."document_id"), (select nullif(trim(c.caption), '') from client_documents d join captures c on c.id = d.capture_id where d.id = "transactions"."document_id")) end`,
      // The caption read first, combined with the attachment: what the money was for (see core/caption.ts).
      captionRead: sql<{ english?: string; purpose?: string | null; acct?: AccountingIntent } | null>`${transactions.extractionRaw}->'caption'`,
      billNo: transactions.billNo,
      billKind: transactions.billKind,
      remarks: transactions.remarks,
      billTax: transactions.billTax,
      category: transactions.category,
      reviewedBy: transactions.reviewedBy,
      onStatement: sql<boolean>`("transactions"."bank_line_id" is not null or exists (select 1 from bank_lines b where b.transaction_id = "transactions"."id"))`,
      flags: transactions.validationFlags,
      explained: explainedIn('transactions'),
      // A bank line that pays an invoice settles that invoice, not only its party's account.
      paysBill: sql<string | null>`case when "transactions"."source" = 'statement' then (select i.bill_no from bank_lines b join transactions i on i.id = b.transaction_id where b.id = "transactions"."bank_line_id" and b.match_state = 'matched' and i.bill_kind in ('sale', 'purchase')) end`,
      // What the client's papers said of the line (see lineSettlement): the invoices it pays together, or its account.
      settled: sql<{ bills?: string[]; ledger?: { name: string; under: string } } | null>`case when "transactions"."source" = 'statement' and "transactions"."reviewed_by" is null then (select a.meta from audit_log a where a.firm_id = "transactions"."firm_id" and a.entity = 'transaction' and a.entity_id = "transactions"."id"::text and a.action = 'transaction.explained' and (a.meta ? 'bills' or a.meta ? 'ledger') order by a.created_at desc limit 1) end`,
    })
    .from(transactions)
    .where(
      and(
        eq(transactions.firmId, firmId),
        eq(transactions.clientId, clientId),
        sql`${transactions.reviewState} not in ('rejected', 'duplicate', 'needs_review')`,
        sql`${transactions.txnStatus} <> 'failed'`,
        sql`${transactions.amountPaise} is not null and ${transactions.amountPaise} > 0`,
        sql`${transactions.txnAt} is not null`,
        // An amount or date that was only inferred (AI guess, the WhatsApp message time) is never posted as if it were
        // verified: it waits until a person has confirmed the entry (reviewed / approved it).
        sql`(${transactions.reviewedBy} is not null or not (coalesce(${transactions.valueSources}->>'amount', '') in ('inferred', 'message_time') or coalesce(${transactions.valueSources}->>'date', '') in ('inferred', 'message_time')))`,
      ),
    )
    .orderBy(asc(transactions.txnAt), asc(transactions.createdAt));
  const entries: BookEntry[] = rows.map((r) => {
    const isCash = r.payMode === 'cash' || (!!r.accountId && kindOf.get(r.accountId) === 'cash');
    return {
      id: r.id,
      shortId: r.shortId,
      txnAt: r.txnAt!.toISOString(),
      amountPaise: r.amountPaise!,
      direction: r.direction === 'inflow' ? 'in' : 'out',
      partyName: r.partyName,
      narration: r.narration,
      accountId: r.accountId,
      bookAccountId: r.accountId ?? (r.payMode === 'cash' ? cashId : null),
      isCash,
      tally: 'unchecked',
      // Kanakku's records are booked as a document's are; goods it bought, as a payment with those words on it.
      source: r.source !== 'kanakku' ? r.source : r.direction === 'outflow' && !r.billKind ? 'screenshot' : 'bill',
      ...(r.source === 'kanakku' ? { paid: true } : {}),
      groupId: r.groupId,
      utr: r.utr,
      transferId: r.transferId,
      caption: r.caption,
      ...(r.captionRead ? { purpose: r.captionRead.purpose ?? null } : {}),
      proofs: [] as ProofKind[],
      bill: billOf(r),
      expenseTax: expenseTaxOf(r),
      // A payment / receipt (no invoice of its own) that names the invoice it pays.
      againstBill: r.billKind ? null : r.billNo || r.paysBill || r.settled?.bills?.join(BILLS_JOIN) || null,
      // A bill (or a bank / cash line that is a bill) carries its own accounting: a payment list naming it only confirms
      // it was paid — it never turns the bill into a bare payment to the party (that would drop the expense / purchase).
      expenseBill: r.billKind === 'expense',
      payFor: !r.billKind && PAY_FOR.has(r.category ?? '') ? (r.category as BookEntry['payFor']) : null,
      cashBook: r.category === 'cash_book_ledger' ? 'ledger' : r.category === 'cash_book' ? 'text' : null,
      toLedger: r.category?.startsWith(OPENING_PAID) ? { name: r.category.slice(OPENING_PAID.length), under: 'Current Liabilities' } : TAX_LEDGERS[r.category ?? ''] ?? r.settled?.ledger ?? null,
      loan: (r.category === 'loan_emi' || r.category === 'loan_in') ? (r.billTax as { loan?: BookEntry['loan'] } | null)?.loan ?? null : null,
    };
  });
  namedInvoices(entries);
  // What each entry's message means in the books (read when it arrived; older entries have none).
  const meanings = new Map(rows.flatMap((r) => (r.captionRead?.acct ? [[r.id, r.captionRead.acct] as const] : [])));
  const bankRefs: BankAccountRef[] = accts.filter((a) => !a.archivedAt).map((a) => ({ id: a.id, kind: a.kind, bankName: a.bankName, nickname: a.nickname, accountType: a.accountType }));
  const reviewed = new Set(rows.filter((r) => r.reviewedBy).map((r) => r.id));
  const flagsOf = new Map(rows.map((r) => [r.id, r.flags ?? []]));
  // What a person wrote to clear a doubt, or about an entry whose message says nothing (the latest remark / narration).
  const open = rows.filter((r) => r.source === 'manual' || (r.flags ?? []).some((f) => DOUBTS[f]) || r.billKind === 'sale' || (r.source === 'statement' ? r.explained : r.source !== 'bill' && !(r.source === 'kanakku' && (r.billKind || r.direction === 'inflow'))));
  const notes = open.length
    ? await tx.select({ id: transactionEdits.transactionId, to: transactionEdits.newValue, at: transactionEdits.createdAt }).from(transactionEdits)
        .where(and(eq(transactionEdits.firmId, firmId), inArray(transactionEdits.transactionId, open.map((r) => r.id)), inArray(transactionEdits.field, ['remarks', 'narration']), isNotNull(transactionEdits.userId)))
        .orderBy(asc(transactionEdits.createdAt))
    : [];
  // The AI's plain English of a typed message is read like a remark; a person's own remark comes after it.
  const clarified = new Map<string, string>(rows.flatMap((r) => (r.source === 'text' && r.captionRead?.english ? [[r.id, r.captionRead.english] as const] : [])));
  for (const [id, v] of rows.filter((r) => r.source === 'manual' && clean(r.narration)).map((r) => [r.id, clean(r.narration)] as const)) clarified.set(id, v);
  // The asset register answered for an asset's sale invoice (see autoAssets); a person's own remark comes after it.
  for (const r of rows) if (r.billKind === 'sale' && r.remarks?.includes(FROM_REGISTER)) clarified.set(r.id, clean(r.remarks));
  for (const n of notes) if (clean(n.to)) clarified.set(n.id, clean(n.to));
  const remarkedAt = new Map(notes.map((n) => [n.id, n.at]));
  const onStatement = new Set(rows.filter((r) => r.onStatement).map((r) => r.id));
  const openings = await bankOpenings(tx, firmId, clientId);
  const ownAccounts = accts.filter((a) => a.kind === 'bank' && !a.archivedAt).map((a) => ({ id: a.id, bankName: a.bankName, last4: a.last4, calledAs: a.calledAs, accountType: a.accountType }));
  const waitingIds = new Set(rows.filter((r) => !r.explained).map((r) => r.id));
  return { entries: entries.filter((e) => !waitingIds.has(e.id)), waiting: entries.filter((e) => waitingIds.has(e.id)), meanings, reviewed, flagsOf, clarified, remarkedAt, onStatement, openings, ownAccounts, bankRefs, accountName: (id: string | null) => (id ? (labels.get(id) ?? null) : null), accountLast4: (id: string | null) => (id ? (last4s.get(id) ?? null) : null) };
}

const refKey = (s: string | null | undefined) => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const sameName = (a: string | null | undefined, b: string | null | undefined) => {
  const x = refKey(a), y = refKey(b);
  return x.length >= 3 && y.length >= 3 && (x === y || x.includes(y) || y.includes(x));
};
/**
 * A payment that names its invoice in words (the caption, the UPI note) settles it: the reference must be, word for
 * word, one invoice number of that same party on the matching side (money in → a sale, money out → a purchase), and
 * only one. Anything less stays on account — an invoice is never marked settled by guess.
 */
function namedInvoices(entries: BookEntry[]): void {
  const invoices = entries.filter((e) => e.bill?.billNo && (e.bill.kind === 'sale' || e.bill.kind === 'purchase'));
  if (!invoices.length) return;
  for (const e of entries) {
    if (e.bill || e.againstBill || !e.partyName) continue;
    const side = e.direction === 'in' ? 'sale' : 'purchase';
    const words = new Set(`${e.caption ?? ''} ${e.narration ?? ''}`.split(/\s+/).map(refKey).filter((w) => w.length >= 3));
    if (!words.size) continue;
    const hits = [...new Set(invoices
      .filter((i) => i.bill!.kind === side && sameName(i.partyName, e.partyName) && words.has(refKey(i.bill!.billNo)))
      .map((i) => i.bill!.billNo!))];
    if (hits.length === 1) e.againstBill = hits[0]!;
  }
}

/** One voucher's worth of entries: a transfer with both sides present, else a single entry. */
function unitsOf(entries: BookEntry[]): BookEntry[][] {
  const byTransfer = new Map<string, BookEntry[]>();
  for (const e of entries) if (e.transferId) byTransfer.set(e.transferId, [...(byTransfer.get(e.transferId) ?? []), e]);
  const units: BookEntry[][] = [];
  const done = new Set<string>();
  for (const e of entries) {
    const legs = e.transferId ? byTransfer.get(e.transferId)! : [];
    const pair = legs.some((l) => l.direction === 'in') && legs.some((l) => l.direction === 'out');
    if (pair) {
      if (done.has(e.transferId!)) continue;
      done.add(e.transferId!);
      units.push(legs);
    } else units.push([e]);
  }
  return units;
}

export const session = (firmId: string): Session => ({ userId: AUTO_BOOKS_ACTOR, firmId, role: 'owner', impersonating: false, space: 'auditos' });

/** Runs `fn` with the Books services bound to this firm's transaction. */
/** Thrown inside a voucher's transaction when a person's posting of the same entry is found: rolls Books' own back. */
class PostedByHand extends Error {
  constructor() { super('Posted by hand from Data entry'); }
}

/** Thrown the same way when an entry was deleted since the sync began: no voucher is made for it. */
class EntryGone extends Error {
  constructor() { super('The entry was deleted'); }
}

/** The entries are still there, and cannot be deleted before this voucher is saved. */
async function stillThere(txnIds: string[]): Promise<void> {
  const rows = await rawTx().select({ id: transactions.id }).from(transactions).where(inArray(transactions.id, txnIds)).orderBy(asc(transactions.id)).for('key share');
  if (rows.length !== new Set(txnIds).size) throw new EntryGone();
}

async function postedByHand(companyId: string, txnIds: string[]): Promise<boolean> {
  const rows = await rawTx().select({ auto: deCapturePostings.auto }).from(deCapturePostings)
    .where(and(eq(deCapturePostings.tallyCompanyId, companyId), inArray(deCapturePostings.transactionId, txnIds)));
  return rows.some((r) => !r.auto);
}

/** Marks the entries posted to `voucherId` by Books — never over a person's posting (then throws PostedByHand). */
async function claimPosting(firmId: string, companyId: string, txnIds: string[], voucherId: string, fingerprint: string): Promise<void> {
  for (const id of txnIds) {
    const [row] = await rawTx()
      .insert(deCapturePostings)
      .values({ firmId, tallyCompanyId: companyId, transactionId: id, status: 'posted', voucherId, fingerprint, error: null, auto: true, createdByUserId: AUTO_BOOKS_ACTOR })
      .onConflictDoUpdate({ target: [deCapturePostings.tallyCompanyId, deCapturePostings.transactionId], set: { status: 'posted', voucherId, fingerprint, error: null, auto: true, updatedAt: new Date() }, setWhere: eq(deCapturePostings.auto, true) })
      .returning({ id: deCapturePostings.id });
    if (!row) throw new PostedByHand();
  }
}

export function inBooks<T>(firmId: string, fn: () => Promise<T>): Promise<T> {
  return withFirm(firmId, (tx) => runWithDb({ tx, firmId, userId: AUTO_BOOKS_ACTOR }, fn));
}

export async function findCompany(firmId: string, clientId: string) {
  return withFirm(firmId, async (tx) => {
    const [co] = await tx
      .select({ id: deCompanies.id, booksBeginFrom: deCompanies.booksBeginFrom, fyBeginMonth: deCompanies.fyBeginMonth })
      .from(deCompanies)
      .where(and(eq(deCompanies.firmId, firmId), eq(deCompanies.clientId, clientId), eq(deCompanies.space, 'auditos'), eq(deCompanies.active, true), isNull(deCompanies.deletedAt)))
      .orderBy(asc(deCompanies.createdAt))
      .limit(1);
    return co ?? null;
  });
}

/** exact: the books begin on that very day (openings as on the day before); else with the financial year of `oldest`. */
export async function createCompany(firmId: string, clientId: string, clientName: string, oldest: string, exact = false) {
  const booksBeginFrom = exact ? oldest : fyFor(oldest).startDate;
  for (const name of [clientName, `${clientName} (Books)`, `${clientName} (${clientId.slice(0, 6)})`]) {
    try {
      await inBooks(firmId, () => BookkeepingCompanyService.create(session(firmId), { name, booksBeginFrom, clientId }));
      return;
    } catch (e) {
      if (!(e instanceof ApiError && e.code === 'duplicate_name')) throw e;
    }
  }
  throw new Error(`Could not name a Books company for client ${clientId}`);
}

/** Makes sure a financial year covers `date` (only on or after the books begin; years never overlap). */
export async function ensureYear(firmId: string, company: { id: string; booksBeginFrom: string; fyBeginMonth: number }, date: string, known: { startDate: string; endDate: string }[]) {
  if (date < company.booksBeginFrom || known.some((f) => f.startDate <= date && date <= f.endDate)) return;
  const fy = fyFor(date, company.fyBeginMonth);
  try {
    await inBooks(firmId, () => BookkeepingFinancialYearService.create(session(firmId), company.id, fy));
    known.push(fy);
  } catch (e) {
    // An odd-shaped year someone made by hand overlaps it: posting into that date then says why.
    logger.warn({ firmId, companyId: company.id, date, err: (e as Error).message }, 'books-sync: could not add financial year');
  }
}

/** A voucher automatic sync made itself and nobody has changed since (version 1). Anything else is a person's. */
async function isUntouchedAuto(firmId: string, companyId: string, voucherId: string): Promise<boolean> {
  return inBooks(firmId, async () => {
    const [v] = await withVoucher(companyId, voucherId);
    return !v || v.status !== 'active' || (await autoOnly(companyId, voucherId, v.createdByUserId, v.version));
  });
}

/** Made by the sync and never changed by a person (the sync's own cancel / restore do not count). */
async function autoOnly(companyId: string, voucherId: string, createdBy: string | null, version: number): Promise<boolean> {
  if (createdBy !== AUTO_BOOKS_ACTOR) return false;
  // A bill-wise allocation note (a later invoice settled by this payment) changes no figure: not counted as an edit.
  const revs = (await prisma.bookkeepingVoucherRevision.findMany({ where: { tallyCompanyId: companyId, voucherId }, select: { actorUserId: true, action: true } })).filter((r) => r.action !== 'bill_allocated');
  // Every version must be a sync revision: a change with no revision row also counts as a person's.
  return revs.length === version && revs.every((r) => r.actorUserId === AUTO_BOOKS_ACTOR);
}

export const PROTECTED_VOUCHER = 'The Books voucher was made or changed by a person, so it was not cancelled automatically: cancel or edit it in Books yourself.';

async function cancelIfActive(firmId: string, companyId: string, voucherId: string | null, reason: string, opts: { force?: boolean } = {}): Promise<boolean> {
  if (!voucherId) return false;
  return inBooks(firmId, async () => {
    const [v] = await withVoucher(companyId, voucherId);
    if (!v || v.status !== 'active') return false;
    // Sync never cancels a person's voucher (one linked because it was already in Books, or edited since posting).
    if (!opts.force && !(await autoOnly(companyId, voucherId, v.createdByUserId, v.version))) throw new Error(PROTECTED_VOUCHER);
    await cancelVoucher(companyId, voucherId, reason, AUTO_BOOKS_ACTOR);
    return true;
  });
}

/**
 * Entries about to be deleted (their WhatsApp photo is removed): cancel their Books vouchers — auto-posted or posted
 * by a person — and drop the postings. Runs before the delete, so a voucher that cannot be cancelled (a locked period)
 * stops the delete instead of leaving a voucher behind with no entry. Returns how many vouchers were cancelled.
 */
export async function removeEntriesFromBooks(firmId: string, txIds: string[], reason: string): Promise<number> {
  if (!txIds.length) return 0;
  const ps = await withFirm(firmId, (tx) =>
    tx.select({ companyId: deCapturePostings.tallyCompanyId, voucherId: deCapturePostings.voucherId }).from(deCapturePostings).where(inArray(deCapturePostings.transactionId, txIds)),
  );
  let cancelled = 0;
  // The entry itself is being deleted: its voucher goes too, whoever made it (as documented above).
  for (const p of ps) if (await cancelIfActive(firmId, p.companyId, p.voucherId, reason, { force: true })) cancelled++;
  await withFirm(firmId, (tx) => tx.delete(deCapturePostings).where(inArray(deCapturePostings.transactionId, txIds)));
  return cancelled;
}

class VoucherStays extends Error {
  override name = 'BooksRefused';
}

/**
 * First step of the transaction that deletes entries: takes their vouchers out of Books, also while Books is still
 * posting them (a file deleted right after it was sent). The entries are held first, so Books waits and then finds them
 * gone (stillThere). A voucher that cannot be cancelled (a locked period) stops the delete. Returns how many went.
 */
export async function takeOutOfBooks(tx: Tx, firmId: string, txIds: string[], reason: string): Promise<number> {
  if (!txIds.length) return 0;
  await tx.select({ id: transactions.id }).from(transactions).where(and(eq(transactions.firmId, firmId), inArray(transactions.id, txIds))).orderBy(asc(transactions.id)).for('update');
  return removeEntriesFromBooks(firmId, txIds, reason).catch((e: Error) => { throw new VoucherStays(`Its Books voucher could not be cancelled: ${e.message}`); });
}

function withVoucher(companyId: string, voucherId: string) {
  return currentCtx()
    .tx.select({ status: deVouchers.status, createdByUserId: deVouchers.createdByUserId, version: deVouchers.version })
    .from(deVouchers)
    .where(and(eq(deVouchers.tallyCompanyId, companyId), eq(deVouchers.id, voucherId), isNull(deVouchers.deletedAt)));
}

const issueText = (issues: { row: number; message: string; severity: string }[]) =>
  [...new Set(issues.filter((i) => i.severity === 'error').map((i) => i.message))].slice(0, 3).join(' · ') || 'The voucher could not be imported.';

/** Posts (or re-posts, links, cancels) everything of one client. Safe to run any number of times. */
/**
 * An entry in the Ledger that Books can never post as it stands is not left out silently: one with no date, or whose
 * date / amount was only worked out (the WhatsApp message time, an AI guess) and never confirmed by a person, goes back
 * to Clarification with the exact reason — never posted with a guessed value, never invisible.
 */
/**
 * Typed messages about a sale that were taken for money paid or received: work done for a customer, goods sent back, a
 * discount given, an order. Only entries nobody has checked and Books has never posted: no voucher there is ever changed.
 */
async function readSales(tx: Tx, firmId: string, clientId: string) {
  const rows = await tx.select({ id: transactions.id, source: transactions.source, words: sql<string | null>`coalesce(${captures.caption}, ${transactions.narration})`, paise: transactions.amountPaise, party: transactions.partyName, flags: transactions.validationFlags, state: transactions.reviewState, kind: transactions.billKind, direction: transactions.direction, client: clients.name })
    .from(transactions).innerJoin(clients, eq(clients.id, transactions.clientId)).leftJoin(captures, eq(captures.id, transactions.captureId))
    .where(and(eq(transactions.firmId, firmId), eq(transactions.clientId, clientId), inArray(transactions.source, ['text', 'screenshot']), inArray(transactions.reviewState, ['needs_review', 'auto_approved']), isNull(transactions.reviewedBy), isNull(transactions.transferId), isNull(transactions.bankLineId),
      sql`not exists (select 1 from de_capture_postings p where p.transaction_id = ${transactions.id})`));
  if (!rows.length) return;
  const customers = new Set((await tx.select({ name: deLedgers.name }).from(deLedgers).innerJoin(deCompanies, eq(deCompanies.id, deLedgers.tallyCompanyId)).innerJoin(deGroups, eq(deGroups.id, deLedgers.groupId))
    .where(and(eq(deCompanies.clientId, clientId), eq(deGroups.name, 'Sundry Debtors')))).map((l) => l.name.toLowerCase()));
  for (const r of rows) {
    const flags = r.flags ?? [];
    const put = (set: Partial<typeof transactions.$inferInsert>) => tx.update(transactions).set({ ...set, updatedAt: new Date() }).where(eq(transactions.id, r.id));
    // "10 chairs" is how many, not a second amount.
    const count = flags.length === 1 && (flags[0] === 'MULTI_AMOUNT' || flags[0] === 'CAPTION_AMOUNT_MISMATCH') && onlyQuantities(r.words, (r.paise ?? 0) / 100);
    if (count) await put({ reviewState: 'auto_approved', validationFlags: [] });
    const deal = buying(r.words);
    // "Customer bought goods from us", with the money received: a sale, whatever "bought" suggested.
    if (r.source === 'screenshot' && deal?.kind === 'sold' && r.direction === 'inflow' && flags.length === 1 && flags[0] === 'LEDGER_UNCLEAR') await put({ reviewState: 'auto_approved', validationFlags: [] });
    if (r.source === 'text' && deal && !count && flags.every((f) => ['DIRECTION_GUESSED', 'LEDGER_UNCLEAR', 'PARTY_MISSING'].includes(f))) {
      const got = /\b(received|recd|got|paid)\b/i.test(r.words ?? '');
      if (deal.kind === 'plan') { await put({ reviewState: 'needs_review', validationFlags: ['LEDGER_UNCLEAR'], billKind: 'journal', transferId: sql`gen_random_uuid()` as never }); continue; }
      if ((deal.kind === 'sold' || deal.kind === 'returned') && !got) {
        const sold = deal.kind === 'sold', party = deal.party;
        await put({ partyName: party, payerName: party, payeeName: null, direction: 'inflow', billKind: sold ? 'sale' : 'purchase_return', reviewState: party ? 'auto_approved' : 'needs_review', validationFlags: party ? [] : ['PARTY_MISSING'] });
        continue;
      }
      if (deal.kind === 'bought' && !r.kind) {
        const p = purchasePurpose(r.words, r.paise ?? 0, r.client);
        // The words say what was bought: nothing is left to ask. Said in other words than "purchased", it is still money out.
        if (p && !('unsaid' in p) && (flags.length || r.direction !== 'outflow')) { await put({ direction: 'outflow', reviewState: 'auto_approved', validationFlags: [] }); continue; }
        if (p && 'unsaid' in p && plainBuying(r.words) !== r.words) { await put({ direction: 'outflow', reviewState: 'needs_review', validationFlags: ['LEDGER_UNCLEAR'] }); continue; }
      }
    }
    if (r.source !== 'text' || (!count && flags.some((f) => f !== 'DIRECTION_GUESSED' && f !== 'PARTY_MISSING'))) continue;
    const m = saleMeaning(r.words, (n) => customers.has(n.toLowerCase()));
    if (!m) continue;
    // (No money moved: like a journal, it is not counted as money in or out.)
    if (!('party' in m)) { await put({ reviewState: 'needs_review', validationFlags: ['LEDGER_UNCLEAR'], billKind: 'journal', transferId: sql`gen_random_uuid()` as never }); continue; }
    const party = m.kind === 'service' || m.kind === 'return' ? m.party ?? r.party : r.party ?? m.party;
    await put({
      partyName: party, payerName: m.kind === 'service' ? party : null, payeeName: m.kind === 'service' ? null : party, direction: m.kind === 'service' ? 'inflow' : 'outflow',
      billKind: m.kind === 'service' ? 'sale' : m.kind === 'return' ? 'sale_return' : 'journal', ...(m.kind === 'discount' ? { transferId: sql`gen_random_uuid()` as never } : {}),
      reviewState: party ? 'auto_approved' : 'needs_review', validationFlags: party ? [] : ['PARTY_MISSING'],
    });
  }
}

async function holdUnpostable(tx: Tx, firmId: string, clientId: string) {
  const held = (await tx.execute(sql`
    update transactions t
       set review_state = 'needs_review',
           validation_flags = (select array_agg(distinct f) from unnest(t.validation_flags || array[
             case when t.txn_at is null or coalesce(t.value_sources->>'date', '') in ('inferred', 'message_time') then 'DATE_FROM_MESSAGE' end,
             case when coalesce(t.value_sources->>'amount', '') in ('inferred', 'message_time') then 'AMOUNT_INFERRED' end
           ]) f where f is not null),
           updated_at = now()
     where t.firm_id = ${firmId} and t.client_id = ${clientId}
       and t.review_state in ('auto_approved', 'approved') and t.txn_status <> 'failed'
       and t.amount_paise is not null and t.amount_paise > 0
       and (t.txn_at is null
            or (t.reviewed_by is null and (coalesce(t.value_sources->>'amount', '') in ('inferred', 'message_time')
                                           or coalesce(t.value_sources->>'date', '') in ('inferred', 'message_time'))))
    returning t.id, t.short_id`)) as unknown as { id: string; short_id: string }[];
  // A photo that does not show whether the money came in or went out, with words that do not say it either ("loan"):
  // never taken for a payment. It waits in Review; the bank line of the same payment answers it (see bank-direction).
  const sides = await tx.select({ id: transactions.id, caption: captures.caption }).from(transactions).innerJoin(captures, eq(captures.id, transactions.captureId))
    .where(and(eq(transactions.firmId, firmId), eq(transactions.clientId, clientId), eq(transactions.source, 'screenshot'), eq(transactions.direction, 'unknown'), isNull(transactions.reviewedBy), isNull(transactions.billKind), isNull(transactions.transferId), eq(transactions.reviewState, 'auto_approved'),
      sql`not exists (select 1 from de_capture_postings p where p.transaction_id = ${transactions.id} and p.voucher_id is not null)`));
  const open = sides.filter((s) => needsDirection(s.caption)).map((s) => s.id);
  // Held only because "purchased …" may be goods, a cost or an asset, when the words do say which ("tea for staff",
  // "office stationery", "laptop"): answered here, so nobody has to.
  const unsure = await tx.select({ id: transactions.id, caption: captures.caption, paise: transactions.amountPaise, client: clients.name }).from(transactions)
    .innerJoin(captures, eq(captures.id, transactions.captureId)).innerJoin(clients, eq(clients.id, transactions.clientId))
    .where(and(eq(transactions.firmId, firmId), eq(transactions.clientId, clientId), eq(transactions.source, 'screenshot'), eq(transactions.direction, 'outflow'), eq(transactions.reviewState, 'needs_review'), isNull(transactions.reviewedBy), isNull(transactions.billKind), isNull(transactions.transferId),
      sql`${transactions.validationFlags} = array['LEDGER_UNCLEAR']::text[]`));
  const told = unsure.filter((u) => { const p = purchasePurpose(u.caption, u.paise ?? 0, u.client); return !!p && !('unsaid' in p); }).map((u) => u.id);
  if (told.length) await tx.update(transactions).set({ reviewState: 'auto_approved', validationFlags: [], updatedAt: new Date() }).where(inArray(transactions.id, told));
  // "Raw material consumed 200": nobody was paid, so there is no person and no direction to ask about.
  const typed = await tx.select({ id: transactions.id, words: transactions.narration }).from(transactions)
    .where(and(eq(transactions.firmId, firmId), eq(transactions.clientId, clientId), eq(transactions.source, 'text'), eq(transactions.reviewState, 'needs_review'), isNull(transactions.reviewedBy), sql`coalesce(${transactions.billKind}, 'sale') = 'sale'`, isNull(transactions.transferId), isNull(transactions.bankLineId),
      sql`${transactions.validationFlags} <@ array['PARTY_MISSING', 'DIRECTION_GUESSED']::text[]`));
  const used = typed.filter((t) => goodsUsed(t.words)).map((t) => t.id);
  if (used.length) await tx.update(transactions).set({ reviewState: 'auto_approved', validationFlags: [], billKind: 'journal', direction: 'outflow', transferId: sql`gen_random_uuid()`, updatedAt: new Date() }).where(inArray(transactions.id, used));
  await readSales(tx, firmId, clientId);
  if (open.length) await tx.update(transactions).set({ reviewState: 'needs_review', validationFlags: sql`array(select distinct f from unnest(${transactions.validationFlags} || array['DIRECTION_GUESSED']) f)`, updatedAt: new Date() }).where(inArray(transactions.id, open));
  if (held.length) logger.info({ firmId, clientId, held: held.map((h) => h.short_id) }, 'books-sync: entries with no confirmed date / amount held for clarification');
}

/**
 * "Bad debts recovered from Kumar 4000 cash" is money received, which is how Books posts it; the message reader files
 * every bad-debt message as a journal with money out. Before such an entry is first posted, the Ledger is made to show
 * the same thing as Books. One already posted is left as it is.
 */
async function alignRecoveries(tx: Tx, firmId: string, clientId: string) {
  const rows = await tx.select({ id: transactions.id, caption: captures.textBody, narration: transactions.narration }).from(transactions)
    .innerJoin(captures, eq(captures.id, transactions.captureId))
    .where(and(eq(transactions.firmId, firmId), eq(transactions.clientId, clientId), eq(transactions.source, 'text'), eq(transactions.billKind, 'journal'), eq(transactions.direction, 'outflow'),
      sql`${transactions.reviewState} not in ('rejected', 'duplicate', 'needs_review')`,
      sql`not exists (select 1 from de_capture_postings p where p.transaction_id = ${transactions.id} and p.voucher_id is not null)`));
  for (const r of rows) {
    if (!badDebtRecovered({ source: 'text', direction: 'out', caption: r.caption, narration: r.narration } as BookEntry, undefined)) continue;
    await tx.update(transactions).set({ direction: 'inflow', billKind: null, ...(/\bcash\b/i.test(r.caption ?? '') ? { payMode: 'cash' as const } : {}), updatedAt: new Date() }).where(eq(transactions.id, r.id));
    await tx.insert(auditLog).values({ firmId, actorUserId: null, action: 'entry.recovery_is_receipt', entity: 'transaction', entityId: r.id, meta: { from: 'journal', to: 'receipt' } });
  }
}

/** The GST rates of the client's own sales bills: 'five' when every one of them charges 5%, 'more' when any charges more. */
function salesGst(entries: BookEntry[]): 'five' | 'more' | null {
  const rates = entries.flatMap((e) => {
    const b = e.bill;
    const tax = b?.kind === 'sale' ? (b.cgstPaise ?? 0) + (b.sgstPaise ?? 0) + (b.igstPaise ?? 0) : 0;
    return tax && b?.taxablePaise ? [(tax / b.taxablePaise) * 100] : [];
  });
  return !rates.length ? null : rates.some((r) => r > 5.5) ? 'more' : 'five';
}

/** A party already in Books with no GSTIN (made from an opening sheet or a payment) gets the one its posted invoice prints. */
async function fillGstin(firmId: string, companyId: string, rows: AuditosRows) {
  for (const l of rows.ledgers) {
    const gstin = (l[4] ?? '').trim().toUpperCase();
    if (!isValidGstin(gstin)) continue;
    await inBooks(firmId, async () => {
      const own = await prisma.bookkeepingLedger.findFirst({ where: { tallyCompanyId: companyId, name: l[0]!, ...alive }, select: { id: true, gstin: true } });
      if (own && !own.gstin?.trim()) await BookkeepingLedgerService.update(session(firmId), companyId, own.id, { gstin });
      else if (own && own.gstin!.trim().toUpperCase() !== gstin) logger.warn({ firmId, companyId, ledger: l[0] }, 'books-sync: the invoice prints another GSTIN than the party has in Books; not changed');
    });
  }
}

/** Sends an entry back to Review with the question it waits for (one a person has already approved, only when `again`). */
async function holdFor(firmId: string, entryId: string, flag: string, again = false) {
  await withFirm(firmId, (tx) => tx.update(transactions)
    .set({ reviewState: 'needs_review', validationFlags: sql`(select array_agg(distinct f) from unnest(${transactions.validationFlags} || string_to_array(${flag}, ' ')) f)`, updatedAt: new Date() })
    .where(and(eq(transactions.firmId, firmId), eq(transactions.id, entryId), ...(again ? [] : [isNull(transactions.reviewedBy)]))));
}

async function holdForItc(firmId: string, entryId: string) {
  await holdFor(firmId, entryId, 'ITC_UNCLEAR');
  logger.info({ firmId, entryId }, 'books-sync: whether its input GST can be claimed is not clear, sent to Review');
}

/** "recovery of bad debt written off on 2026-05-10 (JNL-0003, ₹5000.00)": the party's latest write-off up to that day. */
async function writeOffOf(firmId: string, companyId: string, party: string, upTo: string): Promise<string | null> {
  return inBooks(firmId, async () => {
    const bad = (await prisma.bookkeepingLedger.findMany({ where: { tallyCompanyId: companyId, ...alive }, select: { id: true, name: true } })).filter((l) => /\bbad debts?\b/i.test(l.name) && !/recover|provision|reserve/i.test(l.name));
    if (!bad.length) return null;
    const lines = await prisma.bookkeepingVoucherEntry.findMany({
      where: { tallyCompanyId: companyId, ledgerId: { in: bad.map((l) => l.id) }, entryType: 'dr', voucher: { status: 'active', ...alive } },
      select: { voucher: { select: { date: true, voucherNumber: true, entries: { select: { entryType: true, amountPaise: true, ledger: { select: { name: true } } } } } } },
    });
    const hit = lines.map((l) => l.voucher)
      .filter((v) => v.date <= upTo)
      .flatMap((v) => v.entries.filter((e) => e.entryType === 'cr' && sameName(e.ledger.name, party)).map((e) => ({ v, amount: Number(e.amountPaise) })))
      .sort((a, b) => b.v.date.localeCompare(a.v.date))[0];
    return hit ? `recovery of bad debt written off on ${hit.v.date} (${hit.v.voucherNumber}, ₹${(hit.amount / 100).toFixed(2)})` : null;
  });
}

/** `reread`: an entry whose caption a person just corrected in Books. Its voucher is posted again from the new words, even one changed by hand. */
export async function syncClientToBooks(firmId: string, clientId: string, opts: { reread?: string } = {}): Promise<BooksSyncResult> {
  const out: BooksSyncResult = { state: 'synced', posted: 0, linked: 0, failed: 0, cancelled: 0 };
  const loaded = await withFirm(firmId, async (tx) => {
    const [c] = await tx.select({ name: clients.name, gstin: clients.gstin, on: clients.booksAutoPost, archivedAt: clients.archivedAt, gstRegistration: clients.gstRegistration, issuesInvoices: clients.issuesInvoices }).from(clients).where(and(eq(clients.firmId, firmId), eq(clients.id, clientId)));
    if (!c) return null;
    if (c.on && !c.archivedAt) {
      await holdUnpostable(tx, firmId, clientId);
      await alignRecoveries(tx, firmId, clientId);
      await settleKnownLines(tx, firmId, clientId);
    }
    return { client: c, gstin: c.gstin, ...(await ledgerEntries(tx, firmId, clientId)) };
  });
  if (!loaded || !loaded.client.on || loaded.client.archivedAt) return { ...out, state: 'off' };
  const { client, entries, waiting, meanings, reviewed, flagsOf, clarified, remarkedAt, onStatement, openings, ownAccounts, bankRefs, accountName, accountLast4 } = loaded;

  let company = await findCompany(firmId, clientId);
  if (!company) {
    const first = [entries[0], waiting[0]].flatMap((e) => (e ? [e.txnAt] : [])).sort()[0];
    if (!first) return { ...out, state: 'nothing' };
    await createCompany(firmId, clientId, client.name, istDay(new Date(first)));
    company = await findCompany(firmId, clientId);
    if (!company) throw new Error('Books company was not created');
    out.createdCompany = true;
    logger.info({ firmId, clientId, companyId: company.id }, 'books-sync: Books company created');
  }
  const co = company;
  out.companyId = co.id;
  // The client's GSTIN (typed in, or read off its own papers) belongs on its Books too: the returns, place of supply and
  // the state check use it. One a person has put on Books is never replaced.
  const gstin = client.gstin?.trim().toUpperCase();
  if (gstin && client.gstRegistration !== 'unregistered' && /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(gstin)) {
    await withFirm(firmId, (tx) => tx.update(deCompanies).set({ gstin }).where(and(eq(deCompanies.id, co.id), sql`coalesce(trim(${deCompanies.gstin}), '') = ''`)));
  }
  // Default groups, voucher types and GST ledgers: checked once per sync, not again for every voucher imported below.
  await inBooks(firmId, () => BookkeepingBootstrapService.ensure(co.id));
  // Papers of an earlier year came after these Books began: the start moves back when that is safe (see booksStart).
  const start = await (await import('./booksStart')).startForOlder(firmId, clientId, co).catch((e) => { logger.warn({ firmId, clientId, err: (e as Error).message }, 'books-sync: Books start not moved'); return null; });
  if (start) co.booksBeginFrom = start;

  const postings = await withFirm(firmId, (tx) =>
    tx
      .select({ txId: deCapturePostings.transactionId, status: deCapturePostings.status, voucherId: deCapturePostings.voucherId, fingerprint: deCapturePostings.fingerprint, auto: deCapturePostings.auto, error: deCapturePostings.error, updatedAt: deCapturePostings.updatedAt })
      .from(deCapturePostings)
      .where(eq(deCapturePostings.tallyCompanyId, co.id)),
  );
  const postingOf = new Map(postings.map((p) => [p.txId, p]));

  // Entries no longer in the Ledger: their auto-posted vouchers are cancelled.
  const live = new Set(entries.map((e) => e.id));
  const waitingIds = new Set(waiting.map((e) => e.id));
  for (const p of postings) {
    if (!p.auto || live.has(p.txId)) continue;
    try {
      if (await cancelIfActive(firmId, co.id, p.voucherId, waitingIds.has(p.txId) ? 'Bank line with no match: no voucher until it is matched or explained' : 'Entry left the Ledger (rejected, sent back to Review or a duplicate)')) out.cancelled++;
      await withFirm(firmId, (tx) => tx.delete(deCapturePostings).where(and(eq(deCapturePostings.tallyCompanyId, co.id), eq(deCapturePostings.transactionId, p.txId))));
    } catch (e) {
      if ((e as Error).message === PROTECTED_VOUCHER) {
        // A person's voucher: left alone, and the posting says why (shown on the entry), not retried every sweep.
        await withFirm(firmId, (tx) => tx.update(deCapturePostings).set({ status: 'failed', error: `The entry left the Ledger. ${PROTECTED_VOUCHER}`, auto: false, updatedAt: new Date() })
          .where(and(eq(deCapturePostings.tallyCompanyId, co.id), eq(deCapturePostings.transactionId, p.txId))));
        out.failed++;
        continue;
      }
      // e.g. its year is closed now: the posting stays, so the next sweep tries again.
      logger.warn({ firmId, clientId, companyId: co.id, voucherId: p.voucherId, err: (e as Error).message }, 'books-sync: could not cancel voucher');
      out.failed++;
    }
  }

  const years = await withFirm(firmId, (tx) =>
    tx.select({ startDate: deFinancialYears.startDate, endDate: deFinancialYears.endDate }).from(deFinancialYears).where(eq(deFinancialYears.tallyCompanyId, co.id)),
  );

  // Customers / suppliers the client has invoices with: their payments settle their accounts.
  const parties: KnownParty[] = partiesOf(entries);
  // Advance holders settle later payments (see advanceParties) — only for entries never posted yet, so a voucher
  // already in Books is never re-posted because of this rule.
  const withAdvances: KnownParty[] = [...parties, ...advanceParties(entries)];
  // The client's own Books ledgers (a cash book's "To X" / "By X" posts to X when Books has it).
  const booksLedgers = await booksLedgerMap(firmId, co.id);
  // A company that runs payroll books the salary expense in its payroll voucher (Cr Salary Payable): every salary
  // payment then clears Salary Payable, even one synced before that month's payroll — never the expense twice.
  const runsPayroll = await inBooks(firmId, async () =>
    !!(await prisma.bookkeepingPayrollRun.findFirst({ where: { tallyCompanyId: co.id, status: 'posted', ...alive }, select: { id: true } }))
    || !!(await prisma.bookkeepingEmployee.findFirst({ where: { tallyCompanyId: co.id, ...alive }, select: { id: true } })));
  // What this client's bank lines say about each other (the same payee, a returned cheque).
  const learned = learnFromLines([...entries, ...waiting], client.name);
  const gstOnSales = salesGst(entries);
  // What the client's own sales bills say it deals in: what it sells, it may claim the GST of (see itcEligibility).
  const sells = entries.filter((e) => e.bill?.kind === 'sale').map((e) => clean(e.narration)).join(' . ');
  /** The voucher of one entry after the bookkeeping rules (see accountingRules); the shared rules' own when none applies. */
  const fixedGroups = await inBooks(firmId, async () => {
    const gs = await prisma.bookkeepingGroup.findMany({ where: { tallyCompanyId: co.id, ...alive }, select: { id: true, name: true, parentGroupId: true } });
    const ids = new Set(gs.filter((g) => g.name === 'Fixed Assets').map((g) => g.id));
    for (let grew = true; grew;) { grew = false; for (const g of gs) if (g.parentGroupId && ids.has(g.parentGroupId) && !ids.has(g.id)) { ids.add(g.id); grew = true; } }
    return new Set(['fixed assets', ...gs.filter((g) => ids.has(g.id)).map((g) => g.name.toLowerCase())]);
  });
  /** `own`: the entry's own voucher, when it is in Books already: what Books held without it is what the rules look at. */
  const withRules = async (e: BookEntry, meaning: AccountingIntent | undefined, rows: AuditosRows, own: string | null = null, paysBill = false): Promise<Ruled> => {
    if (e.bill?.reverseCharge) {
      const taxed = reverseChargeTax(e, loaded.gstin);
      if ('error' in taxed) return { ledgers: [], vouchers: [], voucherCount: 0, bills: [], errors: [taxed.error] };
      if (taxed.entry !== e) {
        const r = buildAuditosRows([taxed.entry], (id) => { const n = accountName(id); return n ? bankLedgerFor(n, booksLedgers, accountLast4(id)) : n; }, { parties: withAdvances, booksLedgers, ownName: client.name, learned });
        const itc = itcVerdict(taxed.entry, { clientName: client.name, sells, gstOnSales, reviewed: reviewed.has(e.id) });
        return itc?.verdict === 'blocked' ? withoutCredit(r, itc.why) : r;
      }
    }
    return inBooks(firmId, async () => {
      const day = istDay(new Date(e.txnAt));
      const mine = new Map<string, number>();
      if (own) for (const l of await linesOf(co.id, own)) mine.set(l.ledger.toLowerCase(), (mine.get(l.ledger.toLowerCase()) ?? 0) + (l.side === 'dr' ? 1 : -1) * l.paise);
      const gstins = new Map((await prisma.bookkeepingLedger.findMany({ where: { tallyCompanyId: co.id, name: { in: rows.ledgers.map((l) => l[0]!) }, ...alive }, select: { name: true, gstin: true } })).map((l) => [l.name.toLowerCase(), l.gstin]));
      const sellsElse = entries.filter((x) => x.bill?.kind === 'sale' && x.id !== e.id).map((x) => clean(x.narration)).join(' . ');
      let held: Promise<{ now: Map<string, number>; then: Map<string, number> }> | null = null;
      const balances = () => (held ??= (async () => {
        const of = async (to: string | null) => new Map((await ledgerBalances(co.id, to ? { to } : {})).map((b) => [b.ledgerName.toLowerCase(), b.closingPaise - (mine.get(b.ledgerName.toLowerCase()) ?? 0)]));
        return { now: await of(null), then: await of(day) };
      })());
      const named = (entry: BookEntry, acct: AccountingIntent | undefined, settles: boolean): AuditosRows => {
        const m = acct ? messagePosting(entry, acct, booksLedgers, bankRefs, false, !settles) : { entries: [entry] };
        if ('rows' in m) return m.rows;
        if ('error' in m) return { ledgers: [], vouchers: [], voucherCount: 0, bills: [], errors: [m.error] };
        return buildAuditosRows(m.entries, (id) => { const n = accountName(id); return n ? bankLedgerFor(n, booksLedgers, accountLast4(id)) : n; }, { parties: partiesNamed(withAdvances, entry, settles), booksLedgers, runsPayroll, ownName: client.name, learned });
      };
      return applyAccountingRules({
        entry: e, meaning, clarified: clarified.get(e.id) ?? null, flags: flagsOf.get(e.id) ?? [], clientName: client.name, sells: sellsElse, accounts: ownAccounts, books: booksLedgers, runsPayroll, paysBill, build: named,
        fixedGroups, reviewed: reviewed.has(e.id), onStatement: onStatement.has(e.id),
        openings: openings.filter((o) => o.opening).map((o) => ({ ledger: bankLedgerFor(o.name, booksLedgers, o.last4), paise: o.opening!, date: o.date })),
        gstinOf: (name) => gstins.get(name.toLowerCase()) ?? null,
        billHead: (party, billNo) => billHeadOf(co.id, party, billNo),
        paidByPayroll: (months) => paidByPayroll(co.id, months),
        tdsJournal: (party, paise, on) => tdsJournalOf(co.id, party, paise, on),
        openBalance: async (name) => {
          const { now, then } = await balances();
          const a = now.get(name.toLowerCase()) ?? 0, b = then.get(name.toLowerCase()) ?? 0;
          return Math.sign(a) !== Math.sign(b) ? 0 : Math.abs(a) < Math.abs(b) ? a : b;
        },
        balanceNow: async (name) => (await balances()).now.get(name.toLowerCase()) ?? 0,
        hasEntryOf: async (name, side, paise) => {
          const l = await prisma.bookkeepingLedger.findFirst({ where: { tallyCompanyId: co.id, name, ...alive }, select: { id: true } });
          return !!l && (await prisma.bookkeepingVoucherEntry.count({ where: { tallyCompanyId: co.id, ledgerId: l.id, entryType: side, amountPaise: BigInt(paise), ...(own ? { voucherId: { not: own } } : {}), voucher: { status: 'active', ...alive } } })) > 0;
        },
        debits: async (name) => {
          const l = await prisma.bookkeepingLedger.findFirst({ where: { tallyCompanyId: co.id, name, ...alive }, select: { id: true, openingBalancePaise: true } });
          if (!l) return 0;
          return (Number(l.openingBalancePaise) ? 1 : 0) + (await prisma.bookkeepingVoucherEntry.count({ where: { tallyCompanyId: co.id, ledgerId: l.id, entryType: 'dr', ...(own ? { voucherId: { not: own } } : {}), voucher: { status: 'active', ...alive } } }));
        },
        payrollPosted: async (month) => !!(await prisma.bookkeepingPayrollRun.findFirst({ where: { tallyCompanyId: co.id, period: month, status: 'posted', ...alive }, select: { id: true } })),
      }, rows);
    });
  };
  /**
   * Remarks written after the voucher was posted. Books is never changed for them: when they would make another voucher,
   * the posting says so, and sending the entry back to Review and approving it again posts the new one (the old voucher
   * is cancelled and kept, and nothing moves in a closed year).
   */
  const remarkedSince = async (e: BookEntry, p: (typeof postings)[number], meaning: AccountingIntent | undefined, rows: AuditosRows) => {
    const at = remarkedAt.get(e.id);
    if (!p.voucherId || !at || at <= p.updatedAt) { return; }
    const next = await withRules(e, meaning, rows, p.voucherId);
    const has = await inBooks(firmId, () => linesOf(co.id, p.voucherId!));
    const text = (ls: { ledger: string; side: string; paise: number }[]) => ls.map((l) => `${l.side === 'dr' ? 'Dr' : 'Cr'} ${l.ledger} ₹${(l.paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`).sort().join(', ');
    const now = text(next.vouchers.map((v) => ({ ledger: v[4]!, side: v[5]!, paise: Math.round(Number(v[6]) * 100) })));
    const error = next.errors.length ? `${REMARKS_CHANGED} They no longer say how to post it: ${next.errors[0]}`
      : !now || now.toLowerCase() === text(has).toLowerCase() ? null
        : `${REMARKS_CHANGED} They now mean: ${now}. To correct Books, send this entry back to Review and approve it again; the old voucher is cancelled and kept.`;
    if (error !== p.error) await withFirm(firmId, (tx) => tx.update(deCapturePostings).set({ error }).where(and(eq(deCapturePostings.tallyCompanyId, co.id), eq(deCapturePostings.transactionId, e.id), eq(deCapturePostings.auto, true))));
  };
  // What kind of business it is (client Settings): not registered for GST → GST on bills is cost; no sales invoices →
  // money from customers is income.
  const noGst = client.gstRegistration === 'unregistered' || client.gstRegistration === 'composition';
  const gstWhy = client.gstRegistration === 'composition' ? 'the client is under the GST composition scheme' : 'the client is not registered for GST';
  const noInvoices = client.issuesInvoices === false;
  const byHand = await handVouchers(firmId, clientId, co.id);
  // "Purchase of material" paid to a supplier whose bill is in the Ledger settles that bill (see newPurchase).
  const ofBills = paymentsOfBills(entries);
  const boughtVouchers = [...ofBills].flatMap((id) => postingOf.get(id)?.voucherId ?? []);
  const postedAsPurchase = new Set(boughtVouchers.length ? (await withFirm(firmId, (tx) => tx.select({ id: deVouchers.id }).from(deVouchers).where(and(eq(deVouchers.tallyCompanyId, co.id), inArray(deVouchers.id, boughtVouchers), eq(deVouchers.voucherTypeCode, 'purchase'))))).map((v) => v.id) : []);
  // An advance Kanakku now ties to an invoice moves off the "advance" before that new invoice is posted and adjusts it.
  const tied = (u: BookEntry[]) => (u[0]!.paid && u[0]!.direction === 'in' && !!u[0]!.againstBill && !!postingOf.get(u[0]!.id)?.voucherId ? 0 : 1);
  for (const unit of unitsOf(entries).sort((a, b) => tied(a) - tied(b))) {
    const mine = unit.map((e) => postingOf.get(e.id));
    const reread = !!opts.reread && unit.some((e) => e.id === opts.reread);
    const income = noInvoices && unit.length === 1 && isUninvoicedReceipt(unit[0]!);
    if (mine.some((p) => p && !p.auto)) continue; // a person posted it from Data entry
    let meaning = unit.length === 1 ? meanings.get(unit[0]!.id) : undefined;
    let paysBill = false;
    // May its GST be claimed? A bill that could be either is sent to Review before it is ever posted; one already in
    // Books stays. `steady` builds leave all of this out, so vouchers posted before are recognised and not changed.
    const itc = unit.length === 1 ? itcVerdict(unit[0]!, { clientName: client.name, sells, gstOnSales, reviewed: reviewed.has(unit[0]!.id) }) : null;
    if (!noGst && itc?.verdict === 'review' && !mine.some((p) => p?.voucherId)) {
      await holdForItc(firmId, unit[0]!.id);
      continue;
    }
    const build = (who: KnownParty[], steady: boolean): AuditosRows => {
      const r = buildRows(who, steady);
      if (noGst) return withoutCredit(r, gstWhy);
      return steady || !itc ? r : itc.verdict === 'blocked' ? withoutCredit(r, itc.why) : itc.verdict === 'eligible' ? withCredit(r, unit[0]!) : r;
    };
    const buildRows = (who: KnownParty[], steady: boolean): AuditosRows => {
      const m = meaning ? messagePosting(unit[0]!, meaning, booksLedgers, bankRefs, steady) : { entries: unit };
      if ('rows' in m) return m.rows;
      if ('error' in m) return { ledgers: [], vouchers: [], voucherCount: 0, bills: [], errors: [m.error] };
      return buildAuditosRows(m.entries, (id) => { const n = accountName(id); return n ? bankLedgerFor(n, booksLedgers, accountLast4(id)) : n; }, { parties: who, booksLedgers, runsPayroll, standardNames: steady, ownName: client.name, learned });
    };
    // The GSTIN column (a ledger master detail) is left out, so older vouchers are not re-posted for it.
    // A receipt read as income (no sales invoices) is marked, so turning the setting on or off posts it again.
    const print = (r: AuditosRows) => createHash('sha256').update(JSON.stringify([r.ledgers.map((l) => l.map((c, i) => (i === 4 ? '' : c))), r.vouchers, ...(income ? ['no-invoices'] : []), ...(paysBill ? ['pays-bill'] : [])])).digest('hex').slice(0, 32);
    let rows = build(withAdvances, false);
    let fingerprint = print(rows);
    if (unit.length === 1 && ofBills.has(unit[0]!.id)) {
      // Its bill is here: a payment to the supplier. One posted as a purchase before the bill came is posted again as
      // that; a Payment already in Books from before is left as it is.
      const asRead = { meaning, rows, fingerprint };
      meaning = { kind: 'payment', sure: true, payFor: 'supplier', needsParty: true };
      paysBill = true;
      rows = build(withAdvances, false);
      fingerprint = print(rows);
      const p = mine[0];
      if (p?.voucherId && !postedAsPurchase.has(p.voucherId) && p.fingerprint !== fingerprint) { ({ meaning, rows, fingerprint } = asRead); paysBill = false; }
    }
    // Posted, and still what the entry says — with or without what Books has since learned about people (an advance
    // given, a party's account opened, a ledger of the client's own for a standard head): a voucher already in Books is never posted again because of that.
    const posted = (f: string) => mine.every((p) => p && p.fingerprint === f && p.status === 'posted');
    if (!reread && (posted(fingerprint) || posted(print(build(parties, true))) || posted(print(build(withAdvances, true))))) {
      if (unit.length === 1) await remarkedSince(unit[0]!, mine[0]!, meaning, rows).catch((e) => logger.warn({ firmId, clientId, err: (e as Error).message }, 'books-sync: a changed remark was not compared'));
      continue;
    }
    // Posted, and now unclear only because Books has gained a similar name: the voucher stands.
    if (rows.errors.length && meaning && mine.every((p) => p?.status === 'posted' && p.voucherId)) continue;

    // A person already posted this payment's bank line in Books: that voucher is the payment's, never a second one.
    // (An invoice is posted as itself; the voucher settles it.)
    const theirs = unit.length === 1 && !unit[0]!.bill && !mine.some((p) => p?.voucherId) ? byHand.get(unit[0]!.id) : undefined;
    if (theirs) {
      await inBooks(firmId, () => claimPosting(firmId, co.id, [unit[0]!.id], theirs, fingerprint)).catch((e) => { if (!(e instanceof PostedByHand)) throw e; });
      out.linked++;
      continue;
    }

    const date = rows.vouchers[0]?.[2] ?? '';
    if (date) await ensureYear(firmId, co, date, years);
    const record = (status: 'posted' | 'failed', voucherId: string | null, error: string | null) =>
      withFirm(firmId, async (tx) => {
        // Deleted meanwhile (its vouchers went with it): nothing to note, and the rest of the sync goes on.
        const left = await tx.select({ id: transactions.id }).from(transactions).where(inArray(transactions.id, unit.map((e) => e.id))).for('key share');
        if (left.length !== unit.length) return;
        for (const e of unit) {
          await tx
            .insert(deCapturePostings)
            .values({ firmId, tallyCompanyId: co.id, transactionId: e.id, status, voucherId, fingerprint, error, auto: true, createdByUserId: AUTO_BOOKS_ACTOR })
            .onConflictDoUpdate({ target: [deCapturePostings.tallyCompanyId, deCapturePostings.transactionId], set: { status, voucherId, fingerprint, error, auto: true, updatedAt: new Date() }, setWhere: eq(deCapturePostings.auto, true) });
        }
      });

    // Vouchers cancelled for a re-post: if the new one cannot be posted they come back, so the entry never drops out of Books.
    const cancelledNow: string[] = [];
    const putBack = async () => {
      for (const v of cancelledNow.splice(0)) {
        await inBooks(firmId, () => restoreVoucher(co.id, v, AUTO_BOOKS_ACTOR)).then(() => { out.cancelled--; }, () => undefined);
      }
    };
    try {
      // The entry changed since it was posted: its old voucher goes first (a transfer may have shared it).
      const old = [...new Set(mine.map((p) => p?.voucherId).filter((v): v is string => !!v))];
      const touched: string[] = [];
      if (!reread) for (const v of old) if (!(await isUntouchedAuto(firmId, co.id, v))) touched.push(v);
      if (touched.length) {
        await record('failed', touched[0]!, `The entry changed in the Ledger. ${PROTECTED_VOUCHER}`);
        out.failed++;
        continue;
      }
      for (const v of old) if (await cancelIfActive(firmId, co.id, v, reread ? 'Caption changed — posted again' : 'Entry changed in the Ledger — posted again', { force: reread })) { cancelledNow.push(v); out.cancelled++; }

      // The bookkeeping rules that need what Books holds now. They decide what is posted, not whether it changed: the
      // fingerprint stays that of the entry as read, so a later balance never makes a posted voucher post again.
      let final: Ruled = unit.length === 1 ? await withRules(unit[0]!, meaning, rows, null, paysBill) : rows;
      if (noGst && !final.errors.length) final = { ...final, ...withoutCredit(final, gstWhy) };
      if (income && !final.errors.length && !final.hold) final = { ...final, ...(await asIncome(firmId, co.id, final, booksLedgers)) };
      // A question only a person can answer: the entry waits for it in Review (once; a voucher already in Books stands).
      if (final.hold && !old.length && !(reviewed.has(unit[0]!.id) && flagsOf.get(unit[0]!.id)?.includes(final.hold))) {
        await holdFor(firmId, unit[0]!.id, final.hold, true);
        out.held = (out.held ?? 0) + 1;
        logger.info({ firmId, clientId, entryId: unit[0]!.id, flag: final.hold }, 'books-sync: sent to Review with a question');
        continue;
      }
      const ledgerRows = rowsToObjects(LEDGER_COLUMNS, final.ledgers);
      const voucherRows = rowsToObjects(VOUCHER_COLUMNS, final.vouchers);
      // Bill-wise settlement on the party line (not part of the fingerprint: older vouchers are not re-posted for it).
      for (const b of final.bills ?? []) {
        const line = voucherRows.find((v) => String(v.voucher_key) === b.key && String(v.ledger).toLowerCase() === b.ledger.toLowerCase());
        if (line) Object.assign(line, { bill_ref: b.ref, bill_method: b.method });
      }
      // A bad debt recovered says which write-off it recovers (its voucher and date), when Books has it.
      if (unit.length === 1 && badDebtRecovered(unit[0]!, meaning)) {
        const note = await writeOffOf(firmId, co.id, unit[0]!.partyName ?? '', date);
        if (note) for (const v of voucherRows) v.narration = `${v.narration} · ${note}`;
      }
      const result = final.errors.length || !voucherRows.length
        ? { ok: false as const, error: final.errors[0] ?? 'Nothing to post for this entry.' }
        : await inBooks(firmId, async () => {
        const s = session(firmId);
        await stillThere(unit.map((e) => e.id));
        // A person may have posted this entry from Data entry since the sync began: theirs stands.
        if (await postedByHand(co.id, unit.map((e) => e.id))) throw new PostedByHand();
        // 1. Ledgers: validate, then import (ones already there are skipped).
        const lp = await BookkeepingDataService.validateImport(s, co.id, 'ledgers', ledgerRows);
        if (lp.invalid_rows) return { ok: false as const, error: issueText(lp.issues) };
        if (lp.valid_rows > lp.duplicate_rows) await BookkeepingDataService.commitImport(s, co.id, 'ledgers', ledgerRows, { skipInvalid: true, ensured: true, preview: lp });
        // 2. Voucher: validate, then import — or link the one already in the books.
        const vp = await BookkeepingDataService.validateImport(s, co.id, 'vouchers', voucherRows);
        if (vp.invalid_rows) return { ok: false as const, error: issueText(vp.issues) };
        if (vp.duplicate_rows) {
          const taken = new Set(postings.filter((p) => p.voucherId).map((p) => p.voucherId!));
          const existing = await findImportedVoucher(co.id, voucherRows, taken);
          if (existing) {
            await claimPosting(firmId, co.id, unit.map((e) => e.id), existing, fingerprint);
            return { ok: true as const, voucherId: existing, linked: true };
          }
        }
        const r = await BookkeepingDataService.commitImport(s, co.id, 'vouchers', voucherRows, { ensured: true, preview: vp });
        const key = String(voucherRows[0]?.voucher_key ?? '');
        if ('failed' in r && r.failed) return { ok: false as const, error: r.failures[0]?.message ?? 'The voucher could not be imported.' };
        const voucherId = 'voucher_ids' in r ? r.voucher_ids?.[key] : undefined;
        if (!voucherId) {
          return { ok: false as const, error: 'A voucher with the same date, amount and details is already in Books (linked to another entry). If this is a separate payment, post it by hand.' };
        }
        // Claimed in the voucher's own transaction: if a person's posting got there first, this voucher is undone with it.
        await claimPosting(firmId, co.id, unit.map((e) => e.id), voucherId, fingerprint);
        return { ok: true as const, voucherId, linked: false };
      });
      if (result.ok) {
        await record('posted', result.voucherId, null);
        await fillGstin(firmId, co.id, final).catch((e) => logger.warn({ firmId, clientId, err: (e as Error).message }, 'books-sync: GSTIN not added to the party'));
        if (result.linked) out.linked++;
        else out.posted++;
        // The next entry of this run finds the ledgers this one made.
        for (const [name, under] of final.ledgers) if (!booksLedgers.has(name!.toLowerCase())) booksLedgers.set(name!.toLowerCase(), { name: name!, under: under! });
      } else {
        // A bill whose own figures do not agree: it waits in Review, where it can be corrected (a person's approval stands).
        if (final.errors.length && unit.length === 1 && unit[0]!.bill && !old.length && !reviewed.has(unit[0]!.id) && /correct (it|the tax)/i.test(result.error)) {
          await holdFor(firmId, unit[0]!.id, 'INVOICE_TAX_MISMATCH');
          out.held = (out.held ?? 0) + 1;
        }
        const kept = cancelledNow[0] ?? null;
        await putBack();
        await record('failed', kept, result.error);
        out.failed++;
      }
    } catch (e) {
      if (e instanceof EntryGone) continue; // deleted meanwhile, with the vouchers it had
      if (e instanceof PostedByHand) continue; // the person's voucher stands; nothing of Books' own is kept
      await putBack().catch(() => undefined);
      const msg = e instanceof Error ? e.message : 'Unknown error';
      logger.warn({ firmId, clientId, companyId: co.id, entries: unit.map((u) => u.shortId), err: msg, cause: e instanceof Error && e.cause instanceof Error ? e.cause.message : undefined }, 'books-sync: voucher failed');
      await record('failed', null, msg);
      out.failed++;
    }
  }
  await (await import('./autoTds')).postRentTds(firmId, clientId).catch((e) => logger.warn({ firmId, clientId, err: (e as Error).message }, 'books-sync: TDS on rent not booked'));
  const moved = await inBooks(firmId, () => alignPartySides(co.id, AUTO_BOOKS_ACTOR)).catch((e) => { logger.warn({ firmId, clientId, err: (e as Error).message }, 'books-sync: party accounts not checked for their side'); return []; });
  if (moved.length) logger.info({ firmId, clientId, companyId: co.id, accounts: moved.length }, 'books-sync: party accounts put on the side they belong');
  const removed = await withFirm(firmId, (tx) => tx.select({ meta: auditLog.meta, at: auditLog.createdAt }).from(auditLog).where(and(eq(auditLog.firmId, firmId), eq(auditLog.action, 'statement.remove'), sql`${auditLog.meta}->>'clientId' = ${clientId}`)));
  await dropOpenings(firmId, clientId, removed.map((r) => ({ ...(r.meta as { accountId: string | null; openingPaise: number | null }), at: r.at })).flatMap((m) => (m.accountId && m.openingPaise ? [{ accountId: m.accountId, paise: m.openingPaise, at: m.at }] : [])));
  await syncBankOpenings(firmId, clientId, co.id, new Set(waiting.map((e) => clean(accountName(e.accountId) ?? ''))));
  const gap = await inBooks(firmId, () => openingDifference(co.id));
  if (gap) logger.warn({ firmId, clientId, companyId: co.id, differencePaise: gap }, 'books-sync: the opening balances do not agree, so the Trial Balance will not; no balancing entry is made');
  const fed = await syncStatementLines(firmId, clientId, co.id).catch((e) => logger.warn({ firmId, clientId, err: (e as Error).message }, 'books-sync: statement lines not fed to bank reconciliation'));
  if (fed && (fed.added || fed.matched)) out.bankLines = fed.added + fed.matched;
  await forgetDeleted(firmId, co.id).catch((e) => logger.warn({ firmId, clientId, err: (e as Error).message }, 'books-sync: deleted vouchers not removed'));
  if (out.posted || out.linked || out.failed || out.cancelled) logger.info({ firmId, clientId, ...out }, 'books-sync: done');
  return out;
}

/**
 * User login: no history of deleted vouchers is kept. A firm's books keep theirs, for the audit. One an entry still points
 * to stays (it tells the sync that the entry was dealt with), and so does one in a closed year or made from an order.
 */
export function forgetDeleted(firmId: string, companyId: string): Promise<unknown> {
  return withFirm(firmId, (tx) => tx.execute(sql`delete from de_vouchers v where v.firm_id = ${firmId} and v.company_id = ${companyId} and v.status = 'cancelled'
    and exists (select 1 from firms f where f.id = v.firm_id and f.kind = 'user')
    and not exists (select 1 from de_capture_postings p where p.voucher_id = v.id)
    and not exists (select 1 from de_order_conversions o where o.invoice_voucher_id = v.id)
    and not exists (select 1 from de_financial_years y where y.id = v.financial_year_id and y.closed)`));
}

/** Money in with no invoice of its own, not a loan, transfer, refund or a bill's settlement: what a no-invoice business earns. */
export function isUninvoicedReceipt(e: BookEntry): boolean {
  return e.direction === 'in' && !e.bill && !e.againstBill && !e.transferId && !e.loan && !e.toLedger && !e.cashBook && e.payFor !== 'customer_advance' && e.payFor !== 'supplier_advance';
}

/**
 * A business that gives no sales invoices: a receipt posted to a customer's account is its income (Sales), unless that
 * customer still owes from before (an opening balance or an earlier sale): then it settles that first.
 */
async function asIncome(firmId: string, companyId: string, r: AuditosRows, booksLedgers: Map<string, { name: string; under: string }>): Promise<AuditosRows> {
  const under = (n: string) => r.ledgers.find((l) => l[0]!.toLowerCase() === n.toLowerCase())?.[1] ?? booksLedgers.get(n.toLowerCase())?.under ?? '';
  const cr = r.vouchers.filter((v) => v[5] === 'cr');
  if (cr.length !== 1 || !/^sundry debtors$/i.test(under(cr[0]![4]!))) return r;
  const party = cr[0]![4]!;
  const owed = Math.max((await inBooks(firmId, () => ledgerBalances(companyId, {}))).find((b) => b.ledgerName.toLowerCase() === party.toLowerCase())?.closingPaise ?? 0, 0);
  const paise = Math.round(Number(cr[0]![6]) * 100);
  if (owed >= paise) return r;
  const sales = booksLedgers.get('sales') ?? { name: 'Sales', under: 'Sales Accounts' };
  const settle = Math.max(owed, 0);
  const lines = [...(settle ? [{ ledger: party, under: under(party), paise: settle }] : []), { ledger: sales.name, under: sales.under, paise: paise - settle }];
  const note = `No sales invoices: money from ${party} is income${settle ? ` (₹${(settle / 100).toFixed(2)} settles what it owed)` : ''}`;
  return {
    ...r,
    ledgers: [...r.ledgers.filter((l) => settle || l[0] !== party), ...(r.ledgers.some((l) => l[0] === sales.name) ? [] : [[sales.name, sales.under, '0', 'dr', '', '', '']])],
    vouchers: r.vouchers.flatMap((v) => (v === cr[0] ? lines.map((x) => v.map((c, i) => (i === 4 ? x.ledger : i === 6 ? (x.paise / 100).toFixed(2) : i === 7 ? [c, note].filter(Boolean).join(' · ') : c))) : [v])),
    bills: r.bills.filter((b) => b.ledger !== party || !!settle),
  };
}

export const REMARKS_CHANGED = 'The remarks were changed after this was posted.';

/** The lines of a voucher, by ledger name. */
/** The one purchase / expense ledger a supplier's bill was booked to; null when it is not in Books or was split. */
async function billHeadOf(companyId: string, party: string, billNo: string): Promise<{ name: string; under: string } | null> {
  const key = (s: string | null) => (s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!key(billNo)) return null;
  const vs = await prisma.bookkeepingVoucher.findMany({
    where: { tallyCompanyId: companyId, voucherTypeCode: { in: ['purchase', 'journal', 'payment'] }, referenceNumber: { not: null }, status: 'active', ...alive },
    select: { referenceNumber: true, entries: { select: { entryType: true, ledger: { select: { name: true, group: { select: { name: true } } } } } } },
  });
  const heads = new Map<string, { name: string; under: string }>();
  for (const v of vs) {
    if (key(v.referenceNumber) !== key(billNo) || !v.entries.some((e) => e.entryType === 'cr' && sameName(e.ledger.name, party))) continue;
    for (const e of v.entries) if (e.entryType === 'dr' && /expense|purchase/i.test(e.ledger.group.name)) heads.set(e.ledger.name, { name: e.ledger.name, under: e.ledger.group.name });
  }
  return heads.size === 1 ? [...heads.values()][0]! : null;
}

async function linesOf(companyId: string, voucherId: string) {
  const ls = await prisma.bookkeepingVoucherEntry.findMany({ where: { tallyCompanyId: companyId, voucherId }, select: { entryType: true, amountPaise: true, ledger: { select: { name: true } } } });
  return ls.map((l) => ({ ledger: l.ledger.name, side: l.entryType, paise: Number(l.amountPaise) }));
}

/** Do these words name the party? By its first two words, or its only one. */
export function namedIn(text: string, party: string): boolean {
  const w = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter((x) => x.length > 1);
  const said = new Set(w(text)), want = w(party).slice(0, 2);
  return want.length > 0 && want.every((x) => said.has(x));
}

/** A TDS journal (from a return, Form 16A…) of this party and amount within a month of the day. */
async function tdsJournalOf(companyId: string, said: string, paise: number, day: string): Promise<string | null> {
  const vs = await prisma.bookkeepingVoucher.findMany({
    where: { tallyCompanyId: companyId, referenceNumber: { startsWith: 'TDSP-' }, status: 'active', ...alive },
    select: { voucherNumber: true, date: true, referenceNumber: true, partyLedger: { select: { name: true } } },
  });
  return vs.find((v) => v.referenceNumber!.endsWith(`-${paise}`) && Math.abs(Date.parse(v.date) - Date.parse(day)) <= 31 * 86_400_000 && v.partyLedger && namedIn(said, v.partyLedger.name))?.voucherNumber ?? null;
}

const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();

/** The company's Books ledgers by lower-case name, with the group each is under. */
async function booksLedgerMap(firmId: string, companyId: string) {
  return inBooks(firmId, async () => {
    const gs = await prisma.bookkeepingGroup.findMany({ where: { tallyCompanyId: companyId, ...alive }, select: { id: true, name: true } });
    const gName = new Map(gs.map((g) => [g.id, g.name]));
    const ls = await prisma.bookkeepingLedger.findMany({ where: { tallyCompanyId: companyId, ...alive }, select: { name: true, groupId: true } });
    return new Map(ls.map((l) => [l.name.toLowerCase(), { name: l.name, under: gName.get(l.groupId) ?? 'Suspense A/c' }]));
  });
}

/**
 * The Books ledger of a bank account. Its own name when Books has it; else the one Bank Accounts ledger with the same
 * last 4 digits (an opening sheet's "XYZ Bank A/c XXXXXXXX4521" and a statement's "XYZ Bank (…) XX4521" are one
 * account — never a second bank ledger with a second opening); else its own name (a new ledger).
 */
export function bankLedgerFor(label: string, booksLedgers: Map<string, { name: string; under: string }>, accountLast4?: string | null): string {
  if (booksLedgers.has(label.toLowerCase())) return label;
  const last4 = (n: string) => n.match(/(\d{4})\D*$/)?.[1];
  const d = accountLast4?.match(/\d{4}$/)?.[0] ?? last4(label);
  if (!d) return label;
  const hits = [...booksLedgers.values()].filter((l) => l.under === 'Bank Accounts' && last4(l.name) === d);
  return hits.length === 1 ? hits[0]!.name : label;
}

/** What each bank / cash account of the client opens with: its own opening when one was entered, else its first statement's. */
export async function bankOpenings(tx: Tx, firmId: string, clientId: string) {
  const accts = await tx.select().from(bankAccounts).where(and(eq(bankAccounts.firmId, firmId), eq(bankAccounts.clientId, clientId)));
  const stmts = await tx
    .select({ accountId: bankStatements.bankAccountId, opening: bankStatements.openingBalancePaise, start: bankStatements.periodStart })
    .from(bankStatements)
    .where(and(eq(bankStatements.firmId, firmId), eq(bankStatements.clientId, clientId), eq(bankStatements.parseStatus, 'parsed')))
    .orderBy(sql`${bankStatements.periodStart} asc nulls last`);
  return accts.map((a) => {
    const own = stmts.filter((st) => st.accountId === a.id && st.opening != null);
    // A balance the client only said in a message gives way to its bank statement's printed opening.
    const fromAccount = (a.openingDate != null || Number(a.openingBalancePaise) !== 0 || a.kind === 'cash') && !(a.openingFromMessage && own.length);
    const opening = fromAccount ? Number(a.openingBalancePaise) : own.length ? Number(own[0]!.opening) : null;
    const date = fromAccount ? (a.openingDate ?? (own[0]?.start ? istDay(new Date(own[0].start)) : null)) : (own[0]?.start ? istDay(new Date(own[0].start)) : a.openingDate);
    return { name: clean(accountLabel(a)), kind: a.kind, last4: a.last4, opening, date, autoValues: new Set([0, ...own.map((st) => Number(st.opening)), ...(a.openingFromMessage ? [Number(a.openingBalancePaise)] : [])]),
      /** the opening was entered on the account by a person (not told in a message, not read from a statement) */
      byPerson: (a.openingDate != null || Number(a.openingBalancePaise) !== 0) && !a.openingFromMessage,
      statements: own.map((st) => ({ paise: Number(st.opening), day: st.start ? istDay(new Date(st.start)) : null })) };
  });
}

/** Openings set from the client's opening sheet / trial balance / lists (see openingEvidence). */
async function paperOpenings(firmId: string, clientId: string, companyId: string) {
  const { paperOpeningsCtx } = await import('./openingEvidence');
  return inBooks(firmId, () => paperOpeningsCtx(clientId, companyId));
}

/**
 * A bank statement (or a balance message) was deleted: the opening balance it gave leaves Books with it. The ledger goes
 * to what the statements still there say, else to 0. `gone`: what it gave, per account. A figure a person typed is kept.
 */
export async function dropOpenings(firmId: string, clientId: string, gone: { accountId: string; paise: number; at?: Date }[]) {
  if (!gone.length) return;
  const { accts, wanted, co } = await withFirm(firmId, async (tx) => ({
    accts: await tx.select().from(bankAccounts).where(and(eq(bankAccounts.firmId, firmId), eq(bankAccounts.clientId, clientId))),
    wanted: await bankOpenings(tx, firmId, clientId),
    co: (await tx.select({ id: deCompanies.id }).from(deCompanies).where(and(eq(deCompanies.firmId, firmId), eq(deCompanies.clientId, clientId))))[0],
  }));
  if (!co) return;
  const books = await booksLedgerMap(firmId, co.id);
  const paper = await paperOpenings(firmId, clientId, co.id);
  for (const g of gone) {
    const a = accts.find((x) => x.id === g.accountId);
    if (!a || !g.paise) continue;
    const label = clean(accountLabel(a)), to = wanted.find((w) => w.name === label)?.opening ?? 0;
    if (to === g.paise) continue;
    const [l] = await withFirm(firmId, (tx) => tx.select({ id: deLedgers.id, paise: deLedgers.openingBalancePaise, side: deLedgers.openingBalanceType, updatedAt: deLedgers.updatedAt }).from(deLedgers)
      .where(and(eq(deLedgers.tallyCompanyId, co.id), eq(deLedgers.name, bankLedgerFor(label, books, a.last4)), isNull(deLedgers.deletedAt))));
    if (paper.get(bankLedgerFor(label, books, a.last4).toLowerCase())?.signed === g.paise) continue; // (an opening sheet says it too)
    if (!l || (l.side === 'cr' ? -1 : 1) * Number(l.paise) !== g.paise || (g.at && l.updatedAt > g.at)) continue; // (changed since: a person set it)
    await inBooks(firmId, () => BookkeepingLedgerService.update(session(firmId), co.id, l.id, { openingBalancePaise: Math.abs(to), openingBalanceType: to < 0 ? 'cr' : 'dr' }))
      .catch((e) => logger.warn({ firmId, clientId, ledger: label, err: (e as Error).message }, 'a deleted statement\'s opening balance could not be taken out of Books'));
  }
}

/**
 * A bank (or cash) account's opening balance goes on its Books ledger, the same rule the Ledger page uses: the
 * account's own opening (Clients) when one was entered, else the opening printed on its first parsed statement.
 * Without it the ledger starts from ₹0 and Books disagrees with the bank. A figure a person typed is kept: the
 * ledger is only set while it is 0 or still holds a statement's opening (an earlier statement can arrive later).
 */
async function syncBankOpenings(firmId: string, clientId: string, companyId: string, waitingOn: Set<string>) {
  const wanted = await withFirm(firmId, (tx) => bankOpenings(tx, firmId, clientId));
  const booksLedgers = await booksLedgerMap(firmId, companyId);
  const paper = await paperOpenings(firmId, clientId, companyId);
  const { bankWords, hasNumber } = await import('./openingEvidence');
  for (const w of wanted) {
    // Bank lines wait with no voucher: the bank's ledger is made all the same, so they show in its reconciliation.
    const needed = waitingOn.has(w.name);
    if ((w.opening == null && !needed) || !w.name) continue;
    w.name = bankLedgerFor(w.name, booksLedgers, w.last4);
    // The opening sheet gave this bank's balance with no account number ("HDFC Bank"): it is not added a second time.
    if (w.opening && w.kind === 'bank' && [...paper].some(([k, p]) => p.signed && k !== w.name.toLowerCase() && !hasNumber(k) && bankWords(k) === bankWords(w.name))) w.opening = needed ? 0 : null;
    if (w.opening == null && !needed) continue;
    const signed = (l: { openingBalancePaise: unknown; openingBalanceType: string }) => (l.openingBalanceType === 'cr' ? -1 : 1) * Number(l.openingBalancePaise);
    const [ledger] = await withFirm(firmId, (tx) =>
      tx
        .select({ id: deLedgers.id, openingBalancePaise: deLedgers.openingBalancePaise, openingBalanceType: deLedgers.openingBalanceType })
        .from(deLedgers)
        .where(and(eq(deLedgers.tallyCompanyId, companyId), eq(deLedgers.name, w.name), isNull(deLedgers.deletedAt))),
    );
    if (!ledger) {
      // A bank with money but no voucher yet: without its ledger the money is missing from the Balance Sheet.
      if (!w.opening && !needed) continue;
      try {
        await inBooks(firmId, async () => {
          const g = await prisma.bookkeepingGroup.findFirst({ where: { tallyCompanyId: companyId, name: w.kind === 'cash' ? 'Cash-in-Hand' : 'Bank Accounts', ...alive }, select: { id: true } });
          if (g) await BookkeepingLedgerService.create(session(firmId), companyId, { name: w.name, groupId: g.id, openingBalancePaise: Math.abs(w.opening ?? 0), openingBalanceType: (w.opening ?? 0) < 0 ? 'cr' : 'dr' });
        });
        booksLedgers.set(w.name.toLowerCase(), { name: w.name, under: w.kind === 'cash' ? 'Cash-in-Hand' : 'Bank Accounts' });
        logger.info({ firmId, clientId, companyId, ledger: w.name, opening: w.opening }, 'books-sync: bank ledger made with its opening balance');
      } catch (e) {
        logger.warn({ firmId, clientId, companyId, ledger: w.name, err: (e as Error).message }, 'books-sync: could not make the bank ledger');
      }
      continue;
    }
    const now = signed(ledger);
    if (w.opening == null || now === w.opening || !w.autoValues.has(now)) continue; // already right, or a person set it
    // The client's opening sheet set this figure (even nil, even one a later statement happens to print): it stays.
    if (paper.get(w.name.toLowerCase())?.signed === now) continue;
    try {
      await inBooks(firmId, () =>
        BookkeepingLedgerService.update(session(firmId), companyId, ledger.id, {
          openingBalancePaise: Math.abs(w.opening!),
          openingBalanceType: w.opening! < 0 ? 'cr' : 'dr',
        }),
      );
      logger.info({ firmId, clientId, companyId, ledger: w.name, opening: w.opening }, 'books-sync: bank opening balance set');
    } catch (e) {
      // e.g. a closed financial year: the opening stays as it is; a person can set it after reopening.
      logger.warn({ firmId, clientId, companyId, ledger: w.name, err: (e as Error).message }, 'books-sync: could not set bank opening balance');
    }
  }
}

/** Ledger entry → the active voucher a person matched to (or posted from) that entry's bank line in Books. */
async function handVouchers(firmId: string, clientId: string, companyId: string): Promise<Map<string, string>> {
  const rows = (await withFirm(firmId, (tx) => tx.execute(sql`
    select t.id as tx_id, v.id as voucher_id
      from de_bank_statement_lines m
      join bank_lines b on b.id::text = substr(m.import_batch, 4)
      join transactions t on t.firm_id = ${firmId} and t.client_id = ${clientId} and (t.bank_line_id = b.id or t.id = b.transaction_id)
      join de_voucher_entries e on e.bank_statement_line_id = m.id
      join de_vouchers v on v.id = e.voucher_id and v.status = 'active' and v.deleted_at is null
     where m.company_id = ${companyId} and m.import_batch like 'bl:%' and m.status = 'matched' and m.matched_by_user_id is not null and m.deleted_at is null
  `))) as unknown as { tx_id: string; voucher_id: string }[];
  return new Map(rows.map((r) => [r.tx_id, r.voucher_id]));
}

/**
 * Every parsed bank statement line goes into Books' bank reconciliation (its statement lines), once — keyed by the
 * bank line ("bl:<id>"), and a line a person already imported in Books with the same date, reference, amount and
 * description is taken as that one, never added twice. A line whose Ledger entry is posted is matched to that voucher's
 * own bank entry (same ledger, side and amount): the statement line and the voucher are one transaction, never a
 * second voucher. When the voucher is posted again (the entry changed), the match moves to the new one. A line with no
 * posted voucher stays unmatched in the reconciliation for a person (or a later sync) to settle.
 */
export async function syncStatementLines(firmId: string, clientId: string, companyId: string): Promise<{ added: number; matched: number }> {
  const { lines, accounts, postings, made } = await withFirm(firmId, async (tx) => ({
    // The entry the statement line itself made: it names its line, the line does not name it.
    made: await tx.select({ txnId: transactions.id, lineId: transactions.bankLineId }).from(transactions)
      .where(and(eq(transactions.firmId, firmId), eq(transactions.clientId, clientId), isNotNull(transactions.bankLineId), sql`${transactions.reviewState} not in ('rejected', 'duplicate', 'needs_review')`)),
    lines: await tx
      .select({ id: bankLines.id, postedAt: bankLines.postedAt, narration: bankLines.narration, refNo: bankLines.refNo, utr: bankLines.extractedUtr, debit: bankLines.debitPaise, credit: bankLines.creditPaise, balance: bankLines.balancePaise, txnId: bankLines.transactionId, accountId: bankLines.bankAccountId, state: bankLines.matchState })
      .from(bankLines)
      .innerJoin(bankStatements, eq(bankStatements.id, bankLines.statementId))
      .where(and(eq(bankStatements.firmId, firmId), eq(bankStatements.clientId, clientId), eq(bankStatements.parseStatus, 'parsed'))),
    accounts: await tx.select().from(bankAccounts).where(and(eq(bankAccounts.firmId, firmId), eq(bankAccounts.clientId, clientId))),
    postings: await tx.select({ txnId: deCapturePostings.transactionId, voucherId: deCapturePostings.voucherId }).from(deCapturePostings)
      .where(and(eq(deCapturePostings.tallyCompanyId, companyId), eq(deCapturePostings.status, 'posted'))),
  }));
  if (!lines.length) return { added: 0, matched: 0 };
  const booksLedgers = await booksLedgerMap(firmId, companyId);
  const voucherOf = new Map(postings.filter((p) => p.voucherId).map((p) => [p.txnId, p.voucherId!]));
  const entriesOf = new Map<string, string[]>();
  for (const m of made) entriesOf.set(m.lineId!, [...(entriesOf.get(m.lineId!) ?? []), m.txnId]);
  return inBooks(firmId, async () => {
    // Two syncs of one company take turns, so a bank line is read as "not there yet" by only one of them.
    await lockSequence(null, `statement-lines:${companyId}`);
    const ledgers = await prisma.bookkeepingLedger.findMany({ where: { tallyCompanyId: companyId, ...alive }, select: { id: true, name: true } });
    const idOf = new Map(ledgers.map((l) => [l.name.toLowerCase(), l.id]));
    const ledgerOfAccount = new Map(accounts.map((a) => [a.id, idOf.get(bankLedgerFor(clean(accountLabel(a)), booksLedgers, a.last4).toLowerCase()) ?? null]));
    const have = await prisma.bookkeepingBankStatementLine.findMany({ where: { tallyCompanyId: companyId, ...alive } });
    const byBatch = new Map(have.filter((h) => h.importBatch?.startsWith('bl:')).map((h) => [h.importBatch!, h]));
    const sig = (l: { bankLedgerId: string; date: string; refNumber: string | null; debitPaise: unknown; creditPaise: unknown; description: string }) =>
      `${l.bankLedgerId}|${l.date}|${l.refNumber ?? ''}|${Number(l.debitPaise)}|${Number(l.creditPaise)}|${l.description}`;
    const manual = new Map(have.filter((h) => !h.importBatch?.startsWith('bl:')).map((h) => [sig(h), h]));
    let added = 0, matched = 0;
    for (const b of lines) {
      const bankLedgerId = b.accountId ? ledgerOfAccount.get(b.accountId) : null;
      if (!bankLedgerId) continue; // the account has no Books ledger yet: the next sync, once its first voucher made it
      const data = { bankLedgerId, date: istDay(b.postedAt), description: clean(b.narration) || '—', refNumber: b.utr ?? b.refNo ?? null, debitPaise: Number(b.debit), creditPaise: Number(b.credit), balancePaise: b.balance == null ? null : Number(b.balance) };
      let line = byBatch.get(`bl:${b.id}`) ?? manual.get(sig(data));
      if (!line) {
        line = await prisma.bookkeepingBankStatementLine.create({ data: { tallyCompanyId: companyId, ...data, importBatch: `bl:${b.id}` } });
        added++;
      }
      const vouchers = [...new Set([b.txnId, ...(entriesOf.get(b.id) ?? [])].flatMap((id) => (id && voucherOf.get(id)) || []))];
      const amount = data.creditPaise || data.debitPaise;
      if (!vouchers.length) {
        // A transfer between the client's own accounts makes no entry of its own: it is the one contra voucher of that
        // amount on this bank within three days. Two that fit are left for a person.
        if (b.state !== 'ignored' || line.status === 'matched') continue;
        const at = Date.parse(`${data.date}T00:00:00Z`), off = (n: number) => new Date(at + n * 86_400_000).toISOString().slice(0, 10);
        const fits = await prisma.bookkeepingVoucherEntry.findMany({
          where: { tallyCompanyId: companyId, ledgerId: bankLedgerId, entryType: data.creditPaise ? 'dr' : 'cr', amountPaise: amount, bankStatementLineId: null, voucher: { status: 'active', voucherTypeCode: 'contra', date: { gte: off(-3), lte: off(3) }, ...alive } },
          select: { voucherId: true },
        });
        if (fits.length !== 1) continue;
        vouchers.push(fits[0]!.voucherId);
      }
      const entry = await prisma.bookkeepingVoucherEntry.findFirst({
        where: { tallyCompanyId: companyId, voucherId: { in: vouchers }, ledgerId: bankLedgerId, entryType: data.creditPaise ? 'dr' : 'cr', amountPaise: amount, voucher: { status: 'active', ...alive } },
        select: { id: true, bankStatementLineId: true },
      });
      if (!entry || entry.bankStatementLineId === line.id) continue;
      if (entry.bankStatementLineId) continue; // reconciled to another line by a person: never moved
      const lineId = line.id;
      await prisma.$transaction(async (tx) => {
        // A match to an older (cancelled) voucher of the same entry is released first.
        await tx.bookkeepingVoucherEntry.updateMany({ where: { tallyCompanyId: companyId, bankStatementLineId: lineId }, data: { bankStatementLineId: null, bankDate: null, reconciledAt: null } });
        await tx.bookkeepingVoucherEntry.update({ where: { id: entry.id }, data: { bankStatementLineId: lineId, bankDate: data.date, reconciledAt: new Date(), reconciledByUserId: null } });
        await tx.bookkeepingBankStatementLine.update({ where: { id: lineId }, data: { status: 'matched', matchedAt: new Date(), matchedByUserId: null } });
      });
      matched++;
    }
    if (added || matched) logger.info({ firmId, clientId, companyId, added, matched }, 'books-sync: statement lines fed to bank reconciliation');
    return { added, matched };
  });
}

/**
 * Clients with something to do: a Ledger entry not in Books yet (or that failed), or an auto-posted entry that left
 * the Ledger. The sweep runs this for every firm as a safety net behind the per-change jobs.
 */
export async function clientsNeedingBooksSync(firmId: string): Promise<string[]> {
  return withFirm(firmId, async (tx) => {
    const rows = (await tx.execute(sql`
      select distinct t.client_id as id
        from transactions t
        join clients c on c.id = t.client_id
       where t.firm_id = ${firmId} and c.books_auto_post and c.archived_at is null
         and t.review_state not in ('rejected', 'duplicate', 'needs_review') and t.txn_status <> 'failed'
         and t.amount_paise > 0 and t.txn_at is not null
         -- an unmatched bank line has no voucher on purpose (see explainedIn)
         and ${explainedIn('t')}
         -- just changed: the per-change job (15 s) has it; the sweep only catches what that missed
         and t.updated_at < now() - interval '2 minutes'
         and not exists (
           select 1 from de_capture_postings p join de_companies co on co.id = p.company_id
            where p.transaction_id = t.id and co.space = 'auditos' and co.deleted_at is null and co.client_id = t.client_id
              and p.status <> 'failed')
      union
      select distinct co.client_id as id
        from de_capture_postings p
        join de_companies co on co.id = p.company_id and co.space = 'auditos' and co.deleted_at is null
        join clients c on c.id = co.client_id and c.books_auto_post and c.archived_at is null
        join transactions t on t.id = p.transaction_id
       where p.firm_id = ${firmId} and p.auto
         and (t.review_state in ('rejected', 'duplicate', 'needs_review') or t.txn_status = 'failed' or t.client_id is distinct from co.client_id or not ${explainedIn('t')})
    `)) as unknown as { id: string | null }[];
    return rows.map((r) => r.id).filter((id): id is string => !!id);
  });
}

/**
 * People the client gave an advance to (or took one from), as the caption says ("advance to plumber Shanmugam"):
 * their account carries the advance, so a later payment to them ("paid balance to Shanmugam") settles that same
 * account instead of being booked as an expense. Only advances the Ledger itself holds; nothing is guessed.
 */
export function advanceParties(entries: { partyName?: string | null; caption?: string | null; purpose?: string | null; direction: 'in' | 'out'; bill?: unknown }[]): KnownParty[] {
  const out: KnownParty[] = [];
  for (const e of entries) {
    const name = (e.partyName ?? '').trim();
    if (!name || e.bill || !/\b(advance|adv)\b/i.test(`${e.caption ?? ''} ${e.purpose ?? ''}`)) continue;
    const side: KnownParty['side'] = e.direction === 'out' ? 'supplier' : 'customer';
    if (!out.some((p) => p.side === side && p.name === name)) out.push({ name, side });
  }
  return out;
}
