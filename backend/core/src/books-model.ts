/**
 * Books model (§5.4): plain data shapes and pure calculations shared by the server loader and the screens.
 * Money is integer paise. No categories, no debit/credit wording.
 */
export type ProofKind = 'screenshot' | 'bill' | 'text';
export type TallyChip = 'matched' | 'missing' | 'unchecked' | 'cash';

export interface BooksHomeRow {
  id: string;
  name: string;
  entries: number;
  inPaise: number;
  outPaise: number;
  /** bank lines in the period, not counting ignored ones */
  lines: number;
  matchedLines: number;
  missingProof: number;
  /** matched ÷ (lines − ignored); null when there is no statement for the period */
  coverage: number | null;
  lastActivity: string | null;
}

export interface BookEntry {
  id: string;
  shortId: string;
  txnAt: string;
  amountPaise: number;
  direction: 'in' | 'out';
  partyName: string | null;
  narration: string | null;
  /** "Paid via" as stored (null = Not known yet) */
  accountId: string | null;
  /** the book the entry is written in: its account, or the Cash account for cash entries without one */
  bookAccountId: string | null;
  isCash: boolean;
  tally: TallyChip;
  /** statement = made from a bank statement line that had no proof */
  source: 'screenshot' | 'bill' | 'text' | 'manual' | 'statement' | 'kanakku';
  groupId: string | null;
  utr: string | null;
  /** Bank <-> Cash transfer (cash withdrawn / deposited): both sides share it. Not the client's money in / out. */
  transferId: string | null;
  proofs: ProofKind[];
  /** What the client typed with the WhatsApp screenshot ("rent", "sale"…), if anything. */
  caption?: string | null;
  /**
   * What the money was for, from the caption read first and checked against the attachment (the caption without its
   * company, person, amounts and references). null = the caption says nothing about it; absent = no such reading
   * (older entries): the caption itself is read.
   */
  purpose?: string | null;
  /** A sale / purchase invoice read from WhatsApp: posted as a Sales / Purchase voucher with its GST. */
  bill?: BookBill | null;
  /**
   * An expense bill that is a tax invoice to the client (its GSTIN as buyer, the supplier's GSTIN): its GST, kept
   * apart from the expense as input credit unless the head is a blocked credit (s.17(5)).
   */
  expenseTax?: { partyGstin: string | null; taxablePaise: number | null; cgstPaise: number | null; sgstPaise: number | null; igstPaise: number | null; cessPaise?: number | null } | null;
  /** A payment / receipt that names the invoice it pays (a payment record's "against invoice"): settled bill-wise. */
  againstBill?: string | null;
  /**
   * A payment record from Client Documents says whose account the money is on: a customer's receipt, a supplier's
   * payment, or an advance (kept as the party's advance, never income or expense).
   */
  payFor?: 'customer' | 'supplier' | 'customer_advance' | 'supplier_advance' | null;
  /** The entry is an expense bill (on its own, or a bank / cash line the bill was matched to): its head is booked, never a bare payment to the party. */
  expenseBill?: boolean;
  /** The expense is known to be paid, though not yet from which bank (Kanakku records money spent, never a bill still owed). */
  paid?: boolean;
  /** From a cash book: 'ledger' = its particulars name a ledger ("To X" / "By X"); 'text' = free particulars. */
  cashBook?: 'ledger' | 'text' | null;
  /** a bank line matched to a tax challan: posts to this ledger (GST Payable, TDS Payable, Advance Income Tax) */
  toLedger?: { name: string; under: string } | null;
  /** a bank line matched to the lender's papers: disbursal (net of fee + GST) or EMI (principal + interest) */
  loan?: { lender: string; kind: 'disbursal' | 'emi'; principalPaise: number; interestPaise?: number; feePaise?: number; feeGstPaise?: number; feeGstIgst?: boolean } | null;
}

export interface BookBill {
  /** sale_return = the client's credit note to a customer; purchase_return = a debit note / supplier's credit note */
  kind: 'sale' | 'purchase' | 'sale_return' | 'purchase_return';
  /** a purchase of a fixed asset (machinery, vehicle, computer…): goes to Fixed Assets, not Purchases */
  asset?: boolean;
  /** the asset as the bill prints it: its own ledger under Fixed Assets (the asset register in Books) */
  assetName?: string | null;
  billNo: string | null;
  partyGstin: string | null;
  taxablePaise: number | null;
  cgstPaise: number | null;
  sgstPaise: number | null;
  igstPaise: number | null;
  cessPaise?: number | null;
  /** the round-off the bill prints, when it is more than a rupee */
  roundOffPaise?: number | null;
  /** the invoice prints that GST is payable on reverse charge: the client pays the GST, not the supplier */
  reverseCharge?: boolean;
  /** a credit / debit note: the original invoice it adjusts (allocated against it bill-wise) */
  originalBillNo?: string | null;
}

export interface BookAccount {
  id: string;
  kind: 'bank' | 'cash';
  label: string;
  bankName: string;
  archived: boolean;
  openingPaise: number;
  openingSource: 'account' | 'statement' | 'none';
  /** The day (YYYY-MM-DD, IST) the opening balance is for; entries before it are already inside that balance. */
  openingSince: string | null;
  /** opening + entries from the opening date up to the start of the period */
  broughtForwardPaise: number;
  statements: number;
  /** bank statement balance on or before the period end */
  bankClosing: { paise: number; at: string } | null;
}

/** A bank statement line with no match and no explanation: reconciliation evidence only, in no entry, total or balance. */
export interface PendingBankLine {
  id: string;
  txnAt: string;
  description: string;
  direction: 'in' | 'out';
  amountPaise: number;
  accountId: string | null;
  status: 'unmatched' | 'clarification' | 'confirmation';
  /** what the line may be, for a person to confirm */
  suggestion: string | null;
}
export const PENDING_LABEL: Record<PendingBankLine['status'], string> = { unmatched: 'Unmatched', clarification: 'Waiting for clarification', confirmation: 'Awaiting user confirmation' };

export interface ClientBooks {
  client: { id: string; name: string };
  groups: { id: string; name: string }[];
  accounts: BookAccount[];
  entries: BookEntry[];
  /** bank statement lines waiting for a match or an answer (not entries) */
  pending: PendingBankLine[];
  period: { from: string; to: string };
}

export const signed = (e: Pick<BookEntry, 'direction' | 'amountPaise'>) => (e.direction === 'in' ? e.amountPaise : -e.amountPaise);

export function totals(entries: Pick<BookEntry, 'direction' | 'amountPaise'>[]) {
  let inPaise = 0;
  let outPaise = 0;
  for (const e of entries) {
    if (e.direction === 'in') inPaise += e.amountPaise;
    else outPaise += e.amountPaise;
  }
  return { inPaise, outPaise, netPaise: inPaise - outPaise };
}

export interface RunningRow<T> {
  entry: T;
  balancePaise: number;
}

/** Entries in date order with the balance after each one, starting from `openingPaise`. */
export function runningBalance<T extends Pick<BookEntry, 'direction' | 'amountPaise' | 'txnAt'>>(openingPaise: number, entries: T[]): { rows: RunningRow<T>[]; closingPaise: number } {
  const sorted = [...entries].sort((a, b) => a.txnAt.localeCompare(b.txnAt));
  let bal = openingPaise;
  const rows = sorted.map((entry) => {
    bal += signed(entry);
    return { entry, balancePaise: bal };
  });
  return { rows, closingPaise: bal };
}

/** Entries written in one account's book. */
export const entriesOf = <T extends Pick<BookEntry, 'bookAccountId'>>(entries: T[], accountIds: string[]) => {
  const ids = new Set(accountIds);
  return entries.filter((e) => e.bookAccountId != null && ids.has(e.bookAccountId));
};

/**
 * Entries in an account book for the period: written in one of the accounts and not dated before that account's
 * opening date (the opening balance already holds those).
 */
export function bookEntriesOf<T extends Pick<BookEntry, 'bookAccountId' | 'txnAt'>>(entries: T[], accounts: Pick<BookAccount, 'id' | 'openingSince'>[]) {
  const since = new Map(accounts.map((a) => [a.id, a.openingSince]));
  return entries.filter((e) => {
    if (e.bookAccountId == null || !since.has(e.bookAccountId)) return false;
    const d = since.get(e.bookAccountId);
    return !d || istYmd(e.txnAt) >= d;
  });
}

/** The client's own money in / out: bank <-> cash transfers only move money between their own accounts. */
export const ownMoney = <T extends Pick<BookEntry, 'transferId'>>(entries: T[]) => entries.filter((e) => !e.transferId);

/** First day the running balance went below zero, and the lowest balance (cash in hand cannot really be negative). */
export function firstNegative<T extends Pick<BookEntry, 'txnAt'>>(rows: RunningRow<T>[], openingPaise: number) {
  let lowest = openingPaise;
  let on: string | null = null;
  for (const r of rows) {
    if (r.balancePaise < lowest) lowest = r.balancePaise;
    if (r.balancePaise < 0 && !on) on = istYmd(r.entry.txnAt);
  }
  return { on: openingPaise < 0 ? 'opening' : on, lowestPaise: lowest };
}

const istYmd = (iso: string) => new Date(new Date(iso).getTime() + 330 * 60_000).toISOString().slice(0, 10);

/** By account (Summary bar chart). Entries with no "Paid via" are grouped as "Not known yet". */
export function byAccount(entries: BookEntry[], accounts: Pick<BookAccount, 'id' | 'label'>[]) {
  const out = new Map<string, { key: string; label: string; inPaise: number; outPaise: number; count: number }>();
  for (const a of accounts) out.set(a.id, { key: a.id, label: a.label, inPaise: 0, outPaise: 0, count: 0 });
  for (const e of entries) {
    const k = e.bookAccountId ?? 'none';
    if (!out.has(k)) out.set(k, { key: k, label: 'Not known yet', inPaise: 0, outPaise: 0, count: 0 });
    const r = out.get(k)!;
    r.count += 1;
    if (e.direction === 'in') r.inPaise += e.amountPaise;
    else r.outPaise += e.amountPaise;
  }
  return [...out.values()].filter((r) => r.count > 0);
}

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const istDay = (iso: string) => {
  const d = new Date(new Date(iso).getTime() + 330 * 60_000);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
};
const ymd = (d: Date) => d.toISOString().slice(0, 10);

/** Week (Monday start) buckets for ranges up to ~3 months, else month buckets. Every bucket in the range is present. */
export function byTime(entries: Pick<BookEntry, 'direction' | 'amountPaise' | 'txnAt'>[], from: string, to: string) {
  const start = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  const days = Math.round((end.getTime() - start.getTime()) / 86_400_000) + 1;
  const unit: 'week' | 'month' = days <= 92 ? 'week' : 'month';
  const keyOf = (d: Date) => {
    if (unit === 'month') return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    const dow = (d.getUTCDay() + 6) % 7;
    return ymd(new Date(d.getTime() - dow * 86_400_000));
  };
  const label = (k: string) => (unit === 'month' ? `${MON[Number(k.slice(5, 7)) - 1]} ${k.slice(2, 4)}` : `${Number(k.slice(8))} ${MON[Number(k.slice(5, 7)) - 1]}`);
  const buckets = new Map<string, { key: string; label: string; inPaise: number; outPaise: number }>();
  for (let d = new Date(start); d <= end; d = new Date(d.getTime() + 86_400_000)) {
    const k = keyOf(d);
    if (!buckets.has(k)) buckets.set(k, { key: k, label: label(k), inPaise: 0, outPaise: 0 });
  }
  for (const e of entries) {
    const k = keyOf(istDay(e.txnAt));
    const b = buckets.get(k);
    if (!b) continue;
    if (e.direction === 'in') b.inPaise += e.amountPaise;
    else b.outPaise += e.amountPaise;
  }
  return { unit, rows: [...buckets.values()] };
}

/** "1,23,456.50" / "₹ 500" / "5000" → paise; null when it is not one clear positive amount. */
export function parseAmountInput(s: string): number | null {
  const t = s.replace(/[₹,\s]/g, '').replace(/\/-$/, '');
  const m = /^(\d{1,13})(?:\.(\d{1,2}))?$/.exec(t);
  if (!m) return null;
  const p = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0') || '0');
  return Number.isSafeInteger(p) && p > 0 ? p : null;
}

export const TALLY_LABEL: Record<TallyChip, string> = { matched: 'Matched', missing: 'Missing in bank', unchecked: 'Not checked', cash: 'Cash' };
export const TALLY_TONE = { matched: 'ok', missing: 'bad', unchecked: 'neutral', cash: 'info' } as const;

/** The plain-words note beside the Bank Book: book balance vs the bank statement balance for the same end date. */
export function bankNote(bookClosingPaise: number, bank: { paise: number; at: string } | null) {
  if (!bank) return { kind: 'none' as const, diffPaise: null };
  const diff = bookClosingPaise - bank.paise;
  return { kind: diff === 0 ? ('same' as const) : diff > 0 ? ('book_higher' as const) : ('bank_higher' as const), diffPaise: diff };
}
