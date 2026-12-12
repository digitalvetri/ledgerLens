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
import { createHash } from 'node:crypto';
import {
  and,
  asc,
  bankAccounts,
  bankLines,
  bankStatements,
  clients,
  deCapturePostings,
  deCompanies,
  deFinancialYears,
  deLedgers,
  deVouchers,
  eq,
  inArray,
  isNull,
  sql,
  transactions,
  withFirm,
  type Tx,
} from '@ledgerlens/db';
import { accountLabel, logger } from '@ledgerlens/server';
import type { BookEntry, ProofKind } from '@ledgerlens/core/books-model';
import type { AccountingIntent } from '@ledgerlens/core/caption-accounting';
import { messagePosting, type BankAccountRef } from './messageVouchers';
import { billOf, expenseTaxOf, buildAuditosRows, LEDGER_COLUMNS, partiesOf, rowsToObjects, VOUCHER_COLUMNS, type AuditosRows, type KnownParty } from '../../ledger/ui/auditos-export';
import { alive, currentCtx, lockSequence, prisma, rawTx, runWithDb } from './lib/prisma';
import type { Session } from './lib/auth';
import { ApiError } from './lib/http';
import { BookkeepingCompanyService } from './services/BookkeepingCompanyService';
import { BookkeepingDataService, findImportedVoucher } from './services/BookkeepingDataService';
import { BookkeepingFinancialYearService } from './services/BookkeepingFinancialYearService';
import { BookkeepingLedgerService } from './services/BookkeepingLedgerService';
import { cancelVoucher, restoreVoucher } from './engine/posting';

/** Who the vouchers, ledgers and revisions name as their author. */
export const AUTO_BOOKS_ACTOR = 'auto-books';

export interface BooksSyncResult {
  state: 'off' | 'nothing' | 'synced';
  companyId?: string;
  createdCompany?: boolean;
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
      caption: sql<string | null>`coalesce((select nullif(trim(c.caption), '') from captures c where c.id = "transactions"."capture_id"), (select nullif(trim(d.description), '') from client_documents d where d.id = "transactions"."document_id"), (select nullif(trim(c.caption), '') from client_documents d join captures c on c.id = d.capture_id where d.id = "transactions"."document_id"), case when ${transactions.category} in ('cash_book', 'cash_book_ledger') then nullif(trim(${transactions.remarks}), '') end)`,
      // The caption read first, combined with the attachment: what the money was for (see core/caption.ts).
      captionRead: sql<{ purpose?: string | null; acct?: AccountingIntent } | null>`${transactions.extractionRaw}->'caption'`,
      billNo: transactions.billNo,
      billKind: transactions.billKind,
      billTax: transactions.billTax,
      category: transactions.category,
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
      source: r.source,
      groupId: r.groupId,
      utr: r.utr,
      transferId: r.transferId,
      caption: r.caption,
      ...(r.captionRead ? { purpose: r.captionRead.purpose ?? null } : {}),
      proofs: [] as ProofKind[],
      bill: billOf(r),
      expenseTax: expenseTaxOf(r),
      // A payment / receipt (no invoice of its own) that names the invoice it pays.
      againstBill: !r.billKind && r.billNo ? r.billNo : null,
      // A bill (or a bank / cash line that is a bill) carries its own accounting: a payment list naming it only confirms
      // it was paid — it never turns the bill into a bare payment to the party (that would drop the expense / purchase).
      expenseBill: r.billKind === 'expense',
      payFor: !r.billKind && PAY_FOR.has(r.category ?? '') ? (r.category as BookEntry['payFor']) : null,
      cashBook: r.category === 'cash_book_ledger' ? 'ledger' : r.category === 'cash_book' ? 'text' : null,
      toLedger: TAX_LEDGERS[r.category ?? ''] ?? null,
      loan: (r.category === 'loan_emi' || r.category === 'loan_in') ? (r.billTax as { loan?: BookEntry['loan'] } | null)?.loan ?? null : null,
    };
  });
  namedInvoices(entries);
  // What each entry's message means in the books (read when it arrived; older entries have none).
  const meanings = new Map(rows.flatMap((r) => (r.captionRead?.acct ? [[r.id, r.captionRead.acct] as const] : [])));
  const bankRefs: BankAccountRef[] = accts.filter((a) => !a.archivedAt).map((a) => ({ id: a.id, kind: a.kind, bankName: a.bankName, nickname: a.nickname, accountType: a.accountType }));
  return { entries, meanings, bankRefs, accountName: (id: string | null) => (id ? (labels.get(id) ?? null) : null), accountLast4: (id: string | null) => (id ? (last4s.get(id) ?? null) : null) };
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
async function ensureYear(firmId: string, company: { id: string; booksBeginFrom: string; fyBeginMonth: number }, date: string, known: { startDate: string; endDate: string }[]) {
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
  if (held.length) logger.info({ firmId, clientId, held: held.map((h) => h.short_id) }, 'books-sync: entries with no confirmed date / amount held for clarification');
}

export async function syncClientToBooks(firmId: string, clientId: string): Promise<BooksSyncResult> {
  const out: BooksSyncResult = { state: 'synced', posted: 0, linked: 0, failed: 0, cancelled: 0 };
  const loaded = await withFirm(firmId, async (tx) => {
    const [c] = await tx.select({ name: clients.name, on: clients.booksAutoPost, archivedAt: clients.archivedAt }).from(clients).where(and(eq(clients.firmId, firmId), eq(clients.id, clientId)));
    if (!c) return null;
    if (c.on && !c.archivedAt) await holdUnpostable(tx, firmId, clientId);
    return { client: c, ...(await ledgerEntries(tx, firmId, clientId)) };
  });
  if (!loaded || !loaded.client.on || loaded.client.archivedAt) return { ...out, state: 'off' };
  const { client, entries, meanings, bankRefs, accountName, accountLast4 } = loaded;

  let company = await findCompany(firmId, clientId);
  if (!company) {
    if (!entries.length) return { ...out, state: 'nothing' };
    await createCompany(firmId, clientId, client.name, istDay(new Date(entries[0]!.txnAt)));
    company = await findCompany(firmId, clientId);
    if (!company) throw new Error('Books company was not created');
    out.createdCompany = true;
    logger.info({ firmId, clientId, companyId: company.id }, 'books-sync: Books company created');
  }
  const co = company;
  out.companyId = co.id;

  const postings = await withFirm(firmId, (tx) =>
    tx
      .select({ txId: deCapturePostings.transactionId, status: deCapturePostings.status, voucherId: deCapturePostings.voucherId, fingerprint: deCapturePostings.fingerprint, auto: deCapturePostings.auto })
      .from(deCapturePostings)
      .where(eq(deCapturePostings.tallyCompanyId, co.id)),
  );
  const postingOf = new Map(postings.map((p) => [p.txId, p]));

  // Entries no longer in the Ledger: their auto-posted vouchers are cancelled.
  const live = new Set(entries.map((e) => e.id));
  for (const p of postings) {
    if (!p.auto || live.has(p.txId)) continue;
    try {
      if (await cancelIfActive(firmId, co.id, p.voucherId, 'Entry left the Ledger (rejected, sent back to Review or a duplicate)')) out.cancelled++;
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
  for (const unit of unitsOf(entries)) {
    const mine = unit.map((e) => postingOf.get(e.id));
    if (mine.some((p) => p && !p.auto)) continue; // a person posted it from Data entry
    const meaning = unit.length === 1 ? meanings.get(unit[0]!.id) : undefined;
    const build = (who: KnownParty[], steady: boolean): AuditosRows => {
      const m = meaning ? messagePosting(unit[0]!, meaning, booksLedgers, bankRefs, steady) : { entries: unit };
      if ('rows' in m) return m.rows;
      if ('error' in m) return { ledgers: [], vouchers: [], voucherCount: 0, bills: [], errors: [m.error] };
      return buildAuditosRows(m.entries, (id) => { const n = accountName(id); return n ? bankLedgerFor(n, booksLedgers, accountLast4(id)) : n; }, { parties: who, booksLedgers, runsPayroll, standardNames: steady });
    };
    // The GSTIN column (a ledger master detail) is left out, so older vouchers are not re-posted for it.
    const print = (r: AuditosRows) => createHash('sha256').update(JSON.stringify([r.ledgers.map((l) => l.map((c, i) => (i === 4 ? '' : c))), r.vouchers])).digest('hex').slice(0, 32);
    const rows = build(withAdvances, false);
    const fingerprint = print(rows);
    // Posted, and still what the entry says — with or without what Books has since learned about people (an advance
    // given, a party's account opened, a ledger of the client's own for a standard head): a voucher already in Books is never posted again because of that.
    const posted = (f: string) => mine.every((p) => p && p.fingerprint === f && p.status === 'posted');
    if (posted(fingerprint) || posted(print(build(parties, true))) || posted(print(build(withAdvances, true)))) continue;
    // Posted, and now unclear only because Books has gained a similar name: the voucher stands.
    if (rows.errors.length && meaning && mine.every((p) => p?.status === 'posted' && p.voucherId)) continue;

    const date = rows.vouchers[0]?.[2] ?? '';
    if (date) await ensureYear(firmId, co, date, years);
    const record = (status: 'posted' | 'failed', voucherId: string | null, error: string | null) =>
      withFirm(firmId, async (tx) => {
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
      for (const v of old) if (!(await isUntouchedAuto(firmId, co.id, v))) touched.push(v);
      if (touched.length) {
        await record('failed', touched[0]!, `The entry changed in the Ledger. ${PROTECTED_VOUCHER}`);
        out.failed++;
        continue;
      }
      for (const v of old) if (await cancelIfActive(firmId, co.id, v, 'Entry changed in the Ledger — posted again')) { cancelledNow.push(v); out.cancelled++; }

      const ledgerRows = rowsToObjects(LEDGER_COLUMNS, rows.ledgers);
      const voucherRows = rowsToObjects(VOUCHER_COLUMNS, rows.vouchers);
      // Bill-wise settlement on the party line (not part of the fingerprint: older vouchers are not re-posted for it).
      for (const b of rows.bills ?? []) {
        const line = voucherRows.find((v) => String(v.voucher_key) === b.key && String(v.ledger).toLowerCase() === b.ledger.toLowerCase());
        if (line) Object.assign(line, { bill_ref: b.ref, bill_method: b.method });
      }
      const result = rows.errors.length || !voucherRows.length
        ? { ok: false as const, error: rows.errors[0] ?? 'Nothing to post for this entry.' }
        : await inBooks(firmId, async () => {
        const s = session(firmId);
        // A person may have posted this entry from Data entry since the sync began: theirs stands.
        if (await postedByHand(co.id, unit.map((e) => e.id))) throw new PostedByHand();
        // 1. Ledgers: validate, then import (ones already there are skipped).
        const lp = await BookkeepingDataService.validateImport(s, co.id, 'ledgers', ledgerRows);
        if (lp.invalid_rows) return { ok: false as const, error: issueText(lp.issues) };
        if (lp.valid_rows > lp.duplicate_rows) await BookkeepingDataService.commitImport(s, co.id, 'ledgers', ledgerRows, { skipInvalid: true });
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
        const r = await BookkeepingDataService.commitImport(s, co.id, 'vouchers', voucherRows);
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
        if (result.linked) out.linked++;
        else out.posted++;
        // The next entry of this run finds the ledgers this one made.
        for (const [name, under] of rows.ledgers) if (!booksLedgers.has(name!.toLowerCase())) booksLedgers.set(name!.toLowerCase(), { name: name!, under: under! });
      } else {
        const kept = cancelledNow[0] ?? null;
        await putBack();
        await record('failed', kept, result.error);
        out.failed++;
      }
    } catch (e) {
      if (e instanceof PostedByHand) continue; // the person's voucher stands; nothing of Books' own is kept
      await putBack().catch(() => undefined);
      const msg = e instanceof Error ? e.message : 'Unknown error';
      logger.warn({ firmId, clientId, companyId: co.id, entries: unit.map((u) => u.shortId), err: msg }, 'books-sync: voucher failed');
      await record('failed', null, msg);
      out.failed++;
    }
  }
  await syncBankOpenings(firmId, clientId, co.id);
  await syncStatementLines(firmId, clientId, co.id).catch((e) => logger.warn({ firmId, clientId, err: (e as Error).message }, 'books-sync: statement lines not fed to bank reconciliation'));
  if (out.posted || out.linked || out.failed || out.cancelled) logger.info({ firmId, clientId, ...out }, 'books-sync: done');
  return out;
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

/**
 * A bank (or cash) account's opening balance goes on its Books ledger, the same rule the Ledger page uses: the
 * account's own opening (Clients) when one was entered, else the opening printed on its first parsed statement.
 * Without it the ledger starts from ₹0 and Books disagrees with the bank. A figure a person typed is kept: the
 * ledger is only set while it is 0 or still holds a statement's opening (an earlier statement can arrive later).
 */
async function syncBankOpenings(firmId: string, clientId: string, companyId: string) {
  const wanted = await withFirm(firmId, async (tx) => {
    const accts = await tx.select().from(bankAccounts).where(and(eq(bankAccounts.firmId, firmId), eq(bankAccounts.clientId, clientId)));
    const stmts = await tx
      .select({ accountId: bankStatements.bankAccountId, opening: bankStatements.openingBalancePaise, start: bankStatements.periodStart })
      .from(bankStatements)
      .where(and(eq(bankStatements.firmId, firmId), eq(bankStatements.clientId, clientId), eq(bankStatements.parseStatus, 'parsed')))
      .orderBy(sql`${bankStatements.periodStart} asc nulls last`);
    return accts.map((a) => {
      const own = stmts.filter((st) => st.accountId === a.id && st.opening != null);
      const fromAccount = a.openingDate != null || Number(a.openingBalancePaise) !== 0 || a.kind === 'cash';
      const opening = fromAccount ? Number(a.openingBalancePaise) : own.length ? Number(own[0]!.opening) : null;
      return { name: clean(accountLabel(a)), last4: a.last4, opening, autoValues: new Set([0, ...own.map((st) => Number(st.opening))]) };
    });
  });
  const booksLedgers = await booksLedgerMap(firmId, companyId);
  for (const w of wanted) {
    if (w.opening == null || !w.name) continue;
    w.name = bankLedgerFor(w.name, booksLedgers, w.last4);
    const signed = (l: { openingBalancePaise: unknown; openingBalanceType: string }) => (l.openingBalanceType === 'cr' ? -1 : 1) * Number(l.openingBalancePaise);
    const [ledger] = await withFirm(firmId, (tx) =>
      tx
        .select({ id: deLedgers.id, openingBalancePaise: deLedgers.openingBalancePaise, openingBalanceType: deLedgers.openingBalanceType })
        .from(deLedgers)
        .where(and(eq(deLedgers.tallyCompanyId, companyId), eq(deLedgers.name, w.name), isNull(deLedgers.deletedAt))),
    );
    if (!ledger) continue; // not in Books yet: the next sync sets it once its first voucher made it
    const now = signed(ledger);
    if (now === w.opening || !w.autoValues.has(now)) continue; // already right, or a person set it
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

/**
 * Every parsed bank statement line goes into Books' bank reconciliation (its statement lines), once — keyed by the
 * bank line ("bl:<id>"), and a line a person already imported in Books with the same date, reference, amount and
 * description is taken as that one, never added twice. A line whose Ledger entry is posted is matched to that voucher's
 * own bank entry (same ledger, side and amount): the statement line and the voucher are one transaction, never a
 * second voucher. When the voucher is posted again (the entry changed), the match moves to the new one. A line with no
 * posted voucher stays unmatched in the reconciliation for a person (or a later sync) to settle.
 */
export async function syncStatementLines(firmId: string, clientId: string, companyId: string): Promise<{ added: number; matched: number }> {
  const { lines, accounts, postings } = await withFirm(firmId, async (tx) => ({
    lines: await tx
      .select({ id: bankLines.id, postedAt: bankLines.postedAt, narration: bankLines.narration, refNo: bankLines.refNo, utr: bankLines.extractedUtr, debit: bankLines.debitPaise, credit: bankLines.creditPaise, balance: bankLines.balancePaise, txnId: bankLines.transactionId, accountId: bankLines.bankAccountId })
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
      const voucherId = b.txnId ? voucherOf.get(b.txnId) : undefined;
      if (!voucherId) continue;
      const amount = data.creditPaise || data.debitPaise;
      const entry = await prisma.bookkeepingVoucherEntry.findFirst({
        where: { tallyCompanyId: companyId, voucherId, ledgerId: bankLedgerId, entryType: data.creditPaise ? 'dr' : 'cr', amountPaise: amount, voucher: { status: 'active', ...alive } },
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
         and (t.review_state in ('rejected', 'duplicate', 'needs_review') or t.txn_status = 'failed' or t.client_id is distinct from co.client_id)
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
