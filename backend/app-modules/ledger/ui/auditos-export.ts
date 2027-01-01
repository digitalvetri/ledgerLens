import { ownLedger } from '@ledgerlens/core/own-ledger';
import { ROUND_OFF_LIMIT_PAISE } from '../../data-entry/server/engine/voucherMath';
/**
 * Ledger → Books files. Each WhatsApp entry becomes one balanced voucher in the AuditOS voucher import format
 * (Import / Backup → Vouchers): money out = Payment (Dr party, Cr bank/cash), money in = Receipt (Dr bank/cash, Cr party).
 * A bank-to-cash transfer becomes one Contra. The ledgers file (Import / Backup → Ledgers) creates every ledger the
 * vouchers name; import it first, because the voucher import refuses ledger names the company doesn't have.
 */
import type { BookBill, BookEntry } from '@ledgerlens/core/books-model';
import { cashTransferKind, ignoreReasonFor } from '@ledgerlens/core/line-rules';
import { businessNameMatches } from '@ledgerlens/core/extraction/bill';
import { classLedgerFor } from '@ledgerlens/core/asset-class';
import { EXPENSE_HEAD_WORDS, moreHeadOf } from '@ledgerlens/core/expense-heads';
import { isChequeReturn, narrationParts, paysBill, pickKnownName, purposeHead } from '@ledgerlens/core/bank-narration';
import { isSentToSomeone } from '@ledgerlens/core/line-rules';

/** The AuditOS voucher columns, plus `reference` (the UTR), which the import keeps so the bank statement can be matched. */
export const VOUCHER_COLUMNS = ['voucher_key', 'voucher_type', 'date', 'voucher_number', 'ledger', 'dr_cr', 'amount', 'narration', 'reference'] as const;
export const LEDGER_COLUMNS = ['name', 'under', 'opening_balance', 'dr_cr', 'gstin', 'pan', 'state'] as const;

/** Used when a payment screenshot shows no name, or no account is known yet. Fix them in Books afterwards. */
export const UNKNOWN_PARTY = 'Suspense A/c';
export const UNKNOWN_ACCOUNT = 'Bank (not known yet)';

/** Caption words that name a standard ledger (several spellings → one ledger): shared with core's bill reader. */
const KNOWN = EXPENSE_HEAD_WORDS;
/** Money out with no sale / purchase bill and no caption naming a ledger: an expense, not a supplier. */
export const DEFAULT_EXPENSE = { name: 'Sundry Expenses', under: 'Indirect Expenses' } as const
/** Captions that say the money is the person's own (advance, loan…): the entry stays on the party. */
const KEEP_ON_PARTY = new Set(['advance', 'loan', 'deposit', 'refund', 'return', 'returned', 'transfer', 'self', 'own'])
/** Words that say nothing about what the money was for. */
const NOISE = new Set([
  'paid', 'pay', 'payment', 'payments', 'sent', 'send', 'received', 'receive', 'recd', 'rcvd', 'got', 'done', 'ok', 'okay', 'k', 'pls', 'please',
  'sir', 'madam', 'bro', 'anna', 'akka', 'thanks', 'thank', 'you', 'hi', 'hello', 'the', 'a', 'an', 'of', 'and', 'amount', 'amt', 'rs', 'inr', 'rupees',
  'upi', 'gpay', 'phonepe', 'paytm', 'neft', 'imps', 'rtgs', 'cash', 'cheque', 'chq', 'online', 'today', 'yesterday', 'month', 'monthly', 'this', 'last', 'next',
  'inv', 'invoice', 'bill', 'bills', 'no', 'ref', 'receipt', 'screenshot', 'jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'sept',
  'oct', 'nov', 'dec', 'january', 'february', 'march', 'april', 'june', 'july', 'august', 'september', 'october', 'november', 'december',
])
const STOP_AT = new Set(['to', 'from', 'for', 'by', 'at', 'with'])
const title = (w: string) => w.charAt(0).toUpperCase() + w.slice(1)

/**
 * The ledger a WhatsApp caption names: "rent" → Rent (expense), "sale" → Sales, "purchase from Kumar" → Purchases,
 * a new word ("courier") → a new ledger of that name (money out = expense, money in = income). Null when the caption
 * says nothing useful ("paid", "ok", "Inv 2231") or marks the person's own money ("advance", "loan"): the entry then
 * stays on the party.
 */
/** Sale / purchase words: on money out they never pick Sales / Purchases — only a sale / purchase bill does. */
const TRADE_WORDS = new Set(['sale', 'sales', 'sold', 'purchase', 'purchases', 'bought'])

export function headFromCaption(caption: string | null | undefined, direction: 'in' | 'out'): { name: string; under: string } | null {
  // "that's the amount for X", "it is X": the opening words only point at the payment.
  const said = (caption ?? '').toLowerCase().replace(/^\s*(that|this|these|those|it)\s*(['’]?s\b|is\b|was\b|are\b|were\b|the\b)/, ' ')
  const words = said.replace(/[^a-z\s]/g, ' ').split(/\s+/).filter((w) => w && !(direction === 'out' && TRADE_WORDS.has(w)))
  if (words.some((w) => KEEP_ON_PARTY.has(w))) return null
  const known = words.find((w) => KNOWN[w])
  if (known) return KNOWN[known]!
  const more = direction === 'out' ? moreHeadOf(words.filter((w) => !NOISE.has(w))) : null
  if (more) return more
  const kept: string[] = []
  for (const w of words) {
    if (STOP_AT.has(w)) { if (kept.length) break; continue }
    if (NOISE.has(w) || w.length < 2) continue
    kept.push(w)
    if (kept.length === 3) break
  }
  if (!kept.length) return null
  return { name: kept.map(title).join(' ').slice(0, 40), under: direction === 'out' ? 'Indirect Expenses' : 'Indirect Incomes' }
}

/** The caption marks the person's own money (advance, loan, refund…): the entry stays on the person. */
export function keepsOnParty(caption: string | null | undefined): boolean {
  return (caption ?? '').toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/).some((w) => KEEP_ON_PARTY.has(w))
}

/** Only the standard words (rent, salary, EB, fuel, sale, purchase…): for free text such as a bank narration. */
export function knownHead(text: string | null | undefined): string | null {
  const words = (text ?? '').toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(Boolean);
  if (words.some((w) => KEEP_ON_PARTY.has(w))) return null;
  return words.find((w) => KNOWN[w]) ?? null;
}

const BILL_KINDS = new Set(['sale', 'purchase', 'sale_return', 'purchase_return']);
/** The invoice / note of a loaded entry row (bill_kind + bill_tax), or null (an expense receipt or a payment). */
export function billOf(r: { billKind?: string | null; billNo?: string | null; billTax?: (Omit<BookBill, 'kind' | 'billNo' | 'assetName'> & { asset?: boolean; assetName?: string | null }) | null }): BookBill | null {
  if (!r.billKind || !BILL_KINDS.has(r.billKind)) return null;
  const t = r.billTax;
  return {
    kind: r.billKind as BookBill['kind'], billNo: r.billNo ?? null, partyGstin: t?.partyGstin ?? null, taxablePaise: t?.taxablePaise ?? null,
    cgstPaise: t?.cgstPaise ?? null, sgstPaise: t?.sgstPaise ?? null, igstPaise: t?.igstPaise ?? null, ...(t?.cessPaise ? { cessPaise: t.cessPaise } : {}), ...(t?.roundOffPaise ? { roundOffPaise: t.roundOffPaise } : {}), ...(t?.asset ? { asset: true, ...(t.assetName ? { assetName: t.assetName } : {}) } : {}), ...(t?.reverseCharge ? { reverseCharge: true } : {}), ...(t?.originalBillNo ? { originalBillNo: t.originalBillNo } : {}),
  };
}

/** The GST of an expense bill that is a tax invoice to the client (see BookEntry.expenseTax), or null. */
export function expenseTaxOf(r: { billKind?: string | null; billTax?: { itc?: boolean; partyGstin: string | null; taxablePaise: number | null; cgstPaise: number | null; sgstPaise: number | null; igstPaise: number | null; cessPaise?: number | null } | null }): BookEntry['expenseTax'] {
  const t = r.billTax;
  if (r.billKind !== 'expense' || !t?.itc) return null;
  return { partyGstin: t.partyGstin, taxablePaise: t.taxablePaise, cgstPaise: t.cgstPaise, sgstPaise: t.sgstPaise, igstPaise: t.igstPaise, ...(t.cessPaise ? { cessPaise: t.cessPaise } : {}) };
}

/**
 * Heads whose GST is a blocked credit under s.17(5) (food, gifts, motor vehicles, club / health / travel benefits,
 * personal use): their GST stays part of the expense. Matched on the head's words.
 */
const BLOCKED_ITC = /\b(food|meals?|refreshments?|canteen|catering|restaurant|hotel food|beverages?|tea|coffee|snacks?|gifts?|club|membership|gym|health|medical|insurance|beauty|cosmetic|travel benefit|leave travel|vehicle|car|motor|personal|staff welfare|entertainment|festival)\b/i;

/**
 * The lines of an expense: Dr the head at the taxable value and Dr Input GST, when the bill is a tax invoice to the
 * client and the head's GST is not blocked; else Dr the head at the full amount (GST included in the cost).
 */
function expenseLines(e: BookEntry, head: { name: string; under: string }, addLedger: (name: string, under: string) => void): { ledger: string; paise: number }[] {
  const t = e.expenseTax;
  const whole = [{ ledger: head.name, paise: e.amountPaise }];
  if (!t || BLOCKED_ITC.test(head.name)) return whole;
  const taxes = ([['cgst', t.cgstPaise], ['sgst', t.sgstPaise], ['igst', t.igstPaise], ['cess', t.cessPaise ?? null]] as const).filter(([, p]) => (p ?? 0) > 0) as ['cgst' | 'sgst' | 'igst' | 'cess', number][];
  const tax = taxes.reduce((n, [, p]) => n + p, 0);
  if (!tax || tax >= e.amountPaise) return whole;
  const taxable = e.amountPaise - tax; // a printed round-off stays with the expense
  if (t.taxablePaise && Math.abs(taxable - t.taxablePaise) > ROUND_OFF_LIMIT_PAISE) return whole; // figures do not add up: no credit taken
  const out = [{ ledger: head.name, paise: taxable }];
  for (const [k, p] of taxes) {
    addLedger(INPUT_TAX[k], 'Duties & Taxes');
    out.push({ ledger: INPUT_TAX[k], paise: p });
  }
  return out;
}

const OUTPUT_TAX = { cgst: 'Output CGST', sgst: 'Output SGST', igst: 'Output IGST', cess: 'Output Cess' } as const;
const INPUT_TAX = { cgst: 'Input CGST', sgst: 'Input SGST', igst: 'Input IGST', cess: 'Input Cess' } as const;
const LOAN_INTEREST = { name: 'Interest on Loan', under: 'Indirect Expenses' } as const;
const LOAN_FEE = { name: 'Loan Processing Charges', under: 'Indirect Expenses' } as const;
const SALES = { name: 'Sales', under: 'Sales Accounts' };
const PURCHASES = { name: 'Purchases', under: 'Purchase Accounts' };
const FIXED_ASSETS = { name: 'Fixed Assets', under: 'Fixed Assets' };
/** GST the client owes on a reverse-charge purchase (paid by challan, then set off). */
const RCM_PAYABLE = { name: 'GST Payable on Reverse Charge', under: 'Duties & Taxes' } as const;
/**
 * How each invoice / note is written. `partyDr`: the party is debited (they owe the client more, or the client owes
 * them less). The head (Sales / Purchases) and the GST lines always take the other side.
 *   Sales        Dr Customer        Cr Sales + Output GST
 *   Purchase     Dr Purchases + Input GST            Cr Supplier
 *   Credit Note  Dr Sales + Output GST               Cr Customer       (goods returned by a customer)
 *   Debit Note   Dr Supplier        Cr Purchases + Input GST           (goods returned to a supplier)
 */
const BILL_SPEC: Record<BookBill['kind'], { vtype: string; partyDr: boolean; partyGroup: string; tax: typeof OUTPUT_TAX | typeof INPUT_TAX; head: { name: string; under: string } }> = {
  sale: { vtype: 'Sales', partyDr: true, partyGroup: 'Sundry Debtors', tax: OUTPUT_TAX, head: SALES },
  purchase: { vtype: 'Purchase', partyDr: false, partyGroup: 'Sundry Creditors', tax: INPUT_TAX, head: PURCHASES },
  sale_return: { vtype: 'Credit Note', partyDr: false, partyGroup: 'Sundry Debtors', tax: OUTPUT_TAX, head: SALES },
  purchase_return: { vtype: 'Debit Note', partyDr: true, partyGroup: 'Sundry Creditors', tax: INPUT_TAX, head: PURCHASES },
};

/** A customer / supplier the client has an invoice with: a payment to / from them settles their account. */
export interface KnownParty {
  name: string;
  side: 'customer' | 'supplier';
}

/** An expense bill not paid in cash and not (yet) matched to its bank line: booked as owed to the supplier. */
export const creditExpense = (e: BookEntry) =>
  !e.bill && e.source === 'bill' && e.direction === 'out' && !e.isCash && !e.paid && !e.bookAccountId && !e.payFor && !e.cashBook && !e.transferId && !!clean(e.partyName);

/** The customers / suppliers named on the invoices among `entries`. */
export function partiesOf(entries: BookEntry[]): KnownParty[] {
  const out: KnownParty[] = [];
  for (const e of entries) {
    const name = clean(e.partyName);
    // A cash bill is settled on the spot: its party never carries a balance, so it is not a customer / supplier.
    if (!name || e.isCash) continue;
    if (!e.bill) {
      // An expense bill on credit (not paid in cash, no bank line matched yet): its supplier is owed.
      if (creditExpense(e) && !out.some((p) => p.side === 'supplier' && p.name === name)) out.push({ name, side: 'supplier' });
      continue;
    }
    const side = e.bill.kind === 'sale' || e.bill.kind === 'sale_return' ? 'customer' : 'supplier';
    if (!out.some((p) => p.side === side && p.name === name)) out.push({ name, side });
  }
  return out;
}

/** The person / business named in a bank narration: "UPI/DR/669063389865/A JERIL/SBIN/…" → "A JERIL". */
export function partyFromNarration(narration: string | null | undefined): string | null {
  const n = clean(narration);
  if (!n) return null;
  const NOISE_WORD = /^(upi|dr|cr|neft|imps|rtgs|ib|onl|to|by|from|ref|txn|ach|nach|mb|inb|p2a|p2m|payment|transfer|trf|fund|ft|sbin|hdfc|icic|utib|kkbk|cnrb|ioba|cius|pnb|barb|ubin|idib|yesb|indb|ciub|[a-z]{4}0[a-z0-9]{6})$/i;
  const parts = n.split(/[/|-]+/).map((p) => p.trim()).filter(Boolean);
  const named = parts.filter((p) => /[a-z]{2}/i.test(p) && !/\d{5,}/.test(p) && !NOISE_WORD.test(p) && !p.split(/\s+/).every((w) => NOISE_WORD.test(w)));
  if (!named.length) return null;
  // Strip leading channel words ("BY ONL NEFT RAVI KUMAR" → "RAVI KUMAR").
  const words = named.sort((a, b) => b.length - a.length)[0]!.split(/\s+/);
  while (words.length > 1 && NOISE_WORD.test(words[0]!)) words.shift();
  const name = words.join(' ').trim();
  return name.length >= 3 ? name : null;
}

/** Fixed ledgers a bank line with no proof can name by itself (deterministic; never a new ledger from free text). */
const BANK_CHARGES = { name: 'Bank Charges', under: 'Indirect Expenses' };
const BANK_INTEREST = { name: 'Bank Interest', under: 'Indirect Incomes' };
const INTEREST_PAID = { name: 'Interest Paid', under: 'Indirect Expenses' };
const GST_PAYABLE = { name: 'GST Payable', under: 'Duties & Taxes' };
const TDS_PAYABLE = { name: 'TDS Payable', under: 'Duties & Taxes' };
const TRADE_HEADS = new Set(['Sales', 'Purchases']);

type LineRule = { head: { name: string; under: string } } | { cash: true } | null;
/** What a bank line says by itself: charges, interest, a tax payment, cash in / out, or a standard expense word. */
export function bankLineRule(narration: string | null | undefined, direction: 'in' | 'out', amountPaise: number): LineRule {
  const n = clean(narration);
  if (!n) return null;
  const lineShape = { narration: n, debitPaise: direction === 'out' ? amountPaise : 0, creditPaise: direction === 'in' ? amountPaise : 0 };
  if (cashTransferKind(lineShape)) return { cash: true };
  const reason = ignoreReasonFor(n);
  if (reason === 'interest') return { head: direction === 'in' ? BANK_INTEREST : INTEREST_PAID };
  if (reason) return direction === 'out' ? { head: BANK_CHARGES } : null; // a refund of charges: left for a person
  if (direction === 'out' && /\b(gst\s*(challan|pmt|payment)|cbic|gstn|cpin)\b/i.test(n)) return { head: GST_PAYABLE };
  if (direction === 'out' && /\b(tds|cbdt|itns\s*281|tin[\s-]?nsdl|oltas)\b/i.test(n)) return { head: TDS_PAYABLE };
  // Money sent to a named payee: only its own words say what it was for, never a word of the payee's name.
  if (isSentToSomeone(n)) {
    const said = direction === 'out' ? purposeHead(narrationParts(n).purpose) : null;
    return said ? { head: said } : null;
  }
  const word = knownHead(n);
  const head = word ? KNOWN[word]! : null;
  // "SALES" / "PURCHASE" in a narration is not proof of a sale or purchase: left for a person.
  if (head && !TRADE_HEADS.has(head.name) && direction === 'out') return { head };
  return null;
}

/**
 * What bank lines say about each other. A payee whose other payments are explained ("GODOWN RENT", "BILL PAYMENT") is
 * paid for the same thing when a line carries only a reference number: an expense needs two earlier lines of the same
 * amount that agree; a supplier's account, one. A returned cheque goes back to the party whose deposit it was. Only lines
 * nothing else explains are named here, and never when the explained ones differ.
 */
export function learnFromLines(entries: BookEntry[], ownName?: string | null, parties: KnownParty[] = partiesOf(entries)): Map<string, { name: string; under: string }> {
  const out = new Map<string, { name: string; under: string }>();
  const lines = entries.filter((e) => e.source === 'statement' && !e.toLedger && !e.loan && !e.transferId && !clean(e.caption) && !clean(e.partyName))
    .sort((a, b) => a.txnAt.localeCompare(b.txnAt)).map((e) => ({ e, p: narrationParts(e.narration, ownName) }));
  const suppliers: string[] = [];
  const payee = (n: string) => n.toLowerCase().replace(/[^a-z0-9]/g, '');
  const heads = new Map<string, Set<string>>(), count = new Map<string, number>(), headOf = new Map<string, { name: string; under: string }>();
  for (const { e, p } of lines) {
    if (e.direction !== 'out' || !p.party || !isSentToSomeone(e.narration ?? '')) continue;
    const rule = bankLineRule(e.narration, 'out', e.amountPaise);
    if (rule && 'head' in rule) {
      const k = `${payee(p.party)}|${e.amountPaise}`;
      heads.set(k, (heads.get(k) ?? new Set()).add(rule.head.name)); count.set(k, (count.get(k) ?? 0) + 1); headOf.set(k, rule.head);
    } else if (!rule && paysBill(p.purpose) && !pickKnownName(p.party, suppliers)) suppliers.push(p.party);
  }
  for (const { e, p } of lines) {
    if (e.direction === 'out' && isChequeReturn(e.narration)) {
      const from = lines.filter((x) => x.e.direction === 'in' && x.e.amountPaise === e.amountPaise && x.p.party && x.e.txnAt <= e.txnAt && Date.parse(e.txnAt) - Date.parse(x.e.txnAt) <= 15 * 86_400_000 && /\b(chq|cheque|clg|clearing)/i.test(x.e.narration ?? ''));
      const customer = from.length === 1 ? pickKnownName(from[0]!.p.party, parties.filter((p) => p.side === 'customer').map((p) => p.name)) : null;
      if (customer) out.set(e.id, { name: customer, under: 'Sundry Debtors' });
      continue;
    }
    if (e.direction !== 'out' || !p.party || !isSentToSomeone(e.narration ?? '') || bankLineRule(e.narration, 'out', e.amountPaise)) continue;
    const k = `${payee(p.party)}|${e.amountPaise}`;
    const supplier = pickKnownName(p.party, suppliers);
    if (supplier) out.set(e.id, { name: supplier, under: 'Sundry Creditors' });
    else if (heads.get(k)?.size === 1 && count.get(k)! >= 2 && !/\b(gst|tax|tds)\b/i.test(p.purpose)) out.set(e.id, headOf.get(k)!);
  }
  return out;
}

const ROUND_OFF = 'Round Off';

const istDay = (iso: string) => new Date(new Date(iso).getTime() + 330 * 60_000).toISOString().slice(0, 10);
const rupees = (paise: number) => (paise / 100).toFixed(2);
const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();

function csvCell(v: string): string {
  return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}
export function toCsv(headers: readonly string[], rows: string[][]): string {
  return [headers.join(','), ...rows.map((r) => r.map(csvCell).join(','))].join('\n') + '\n';
}

export interface AuditosRows {
  /** In LEDGER_COLUMNS order. */
  ledgers: string[][];
  /** In VOUCHER_COLUMNS order, one row per voucher line. */
  vouchers: string[][];
  voucherCount: number;
  /**
   * Bill-wise settlement for the party line of a voucher (Books outstandings / ageing): an invoice opens its bill
   * ('new'), a payment that names the invoice settles it ('against'), an advance stays as one. Kept apart from the
   * CSV rows so the AuditOS import file and the posted vouchers' fingerprints do not change.
   */
  bills: { key: string; ledger: string; ref: string; method: 'new' | 'against' | 'advance' }[];
  /** vouchers that could not be written (e.g. debits ≠ credits): never posted */
  errors: string[];
}

export interface AuditosFiles {
  vouchers: string;
  ledgers: string;
  voucherCount: number;
}

/**
 * `accountName` names the bank/cash ledger of an entry (its account label). `entries` may be in any order; the
 * vouchers come out oldest first.
 */
export function buildAuditosFiles(entries: BookEntry[], accountName: (accountId: string | null) => string | null, known: BookEntry[] = entries): AuditosFiles {
  // `known`: the whole Ledger, when only part of it is sent. A payment still settles a supplier whose bill went earlier.
  const parties = partiesOf(known);
  const r = buildAuditosRows(entries, accountName, { parties, learned: learnFromLines(known, null, parties) });
  return { vouchers: toCsv(VOUCHER_COLUMNS, r.vouchers), ledgers: toCsv(LEDGER_COLUMNS, r.ledgers), voucherCount: r.voucherCount };
}

/** The entries Books would post to Suspense A/c: no proof says who or what they were (ask the client for these). */
export function suspenseEntries(entries: BookEntry[], accountName: (accountId: string | null) => string | null): BookEntry[] {
  const r = buildAuditosRows(entries, accountName);
  const keys = new Set(r.vouchers.filter((v) => v[4] === UNKNOWN_PARTY).map((v) => v[0]));
  return entries.filter((e) => keys.has(e.shortId || e.id));
}

/** Rows → the objects the AuditOS import takes (keyed by column name). */
export function rowsToObjects(headers: readonly string[], rows: string[][]): Record<string, string>[] {
  return rows.map((r) => Object.fromEntries(headers.map((h, i) => [h, r[i] ?? ''])));
}

/**
 * Options:
 *  - `paymentsAreExpenses` (default, WhatsApp entries): money out that is not a sale / purchase bill goes to an
 *    expense ledger. The Book converter turns it off: a client's own book names its parties itself.
 *  - `parties`: customers / suppliers the client has invoices with. A payment to a supplier (or from a customer) then
 *    settles that party's account (Dr Supplier / Cr Customer) instead of being an expense or income.
 *
 * Rules, in order, for an entry that is not an invoice or a bank ↔ cash transfer:
 *   1. the WhatsApp caption names a ledger ("rent", "tea") → that ledger;  "advance" / "loan" → stays on the person
 *   2. the person is a known customer / supplier → their ledger (settles the invoice)
 *   3. a bank statement line with no proof → what the narration says by itself (bank charges, interest, GST / TDS
 *      payment, rent, salary, EB…, cash withdrawal / deposit as a Contra); otherwise Suspense A/c, to be explained
 *   4. other money out (a WhatsApp payment) → Sundry Expenses
 *   5. other money in → the payer's account (Sundry Debtors), never Sales
 */
export function buildAuditosRows(
  entries: BookEntry[],
  accountName: (accountId: string | null) => string | null,
  opts: { paymentsAreExpenses?: boolean; parties?: KnownParty[]; booksLedgers?: Map<string, { name: string; under: string }>; runsPayroll?: boolean; standardNames?: boolean; ownName?: string | null; learned?: Map<string, { name: string; under: string }> } = {},
): AuditosRows {
  const paymentsAreExpenses = opts.paymentsAreExpenses ?? true;
  const parties = opts.parties ?? partiesOf(entries);
  const ledgers = new Map<string, { name: string; under: string; gstin?: string }>(); // lower-case name → first use wins
  const addLedger = (name: string, under: string, gstin?: string | null) => {
    const had = ledgers.get(name.toLowerCase());
    if (!had) ledgers.set(name.toLowerCase(), { name, under, gstin: gstin ?? '' });
    else if (gstin && !had.gstin) had.gstin = gstin;
  };
  const accountOf = (e: BookEntry) => {
    const name = clean(accountName(e.bookAccountId)) || (e.isCash ? 'Cash' : UNKNOWN_ACCOUNT);
    addLedger(name, e.isCash ? 'Cash-in-Hand' : 'Bank Accounts');
    return name;
  };
  const knownParty = (name: string | null, side: KnownParty['side']) =>
    pickKnownName(name, parties.filter((p) => p.side === side).map((p) => p.name));
  const learned = opts.learned ?? learnFromLines(entries, opts.ownName, parties);

  const sorted = [...entries].sort((a, b) => a.txnAt.localeCompare(b.txnAt));
  const byTransfer = new Map<string, BookEntry[]>();
  for (const e of sorted) if (e.transferId) byTransfer.set(e.transferId, [...(byTransfer.get(e.transferId) ?? []), e]);

  // A standard head the client's books keep under their own name goes to that ledger.
  const own = (h: { name: string; under: string }) => (opts.standardNames ? h : ownLedger(h, opts.booksLedgers?.values()));
  // Returns have their own ledger only in books that keep one ("Sales Returns"); else they net off Sales / Purchases.
  const returns = (kind: BookBill['kind'], usual: { name: string; under: string }) => {
    if (kind !== 'sale_return' && kind !== 'purchase_return') return usual;
    const std = kind === 'sale_return' ? { name: 'Sales Returns', under: SALES.under } : { name: 'Purchase Returns', under: PURCHASES.under };
    const kept = own(std);
    return !opts.standardNames && opts.booksLedgers?.has(kept.name.toLowerCase()) ? kept : usual;
  };

  const rows: string[][] = [];
  const errors: string[] = [];
  const bills: AuditosRows['bills'] = [];
  let count = 0;
  const seenTransfers = new Set<string>();
  /** Adds one voucher, only if its debits equal its credits. */
  const push = (lines: string[][]) => {
    const sum = (side: string) => lines.filter((l) => l[5] === side).reduce((n, l) => n + Math.round(Number(l[6]) * 100), 0);
    const dr = sum('dr'), cr = sum('cr');
    if (dr !== cr || dr <= 0 || lines.some((l) => !(Number(l[6]) > 0))) {
      errors.push(`Voucher ${lines[0]?.[0] ?? ''} does not balance (Dr ${rupees(dr)} ≠ Cr ${rupees(cr)}): not posted`);
      return;
    }
    rows.push(...lines);
    count++;
  };

  for (const e of sorted) {
    const date = istDay(e.txnAt);
    const amount = rupees(e.amountPaise);
    const key = e.shortId || e.id;
    const fromStatement = e.source === 'statement';
    // The pieces of a bank line that could be a name: the one that is a known customer / supplier is who it is.
    const printed = fromStatement && !clean(e.partyName) ? [...new Set(narrationParts(e.narration, opts.ownName).names.map((n) => knownParty(n, e.direction === 'out' ? 'supplier' : 'customer')).filter((n): n is string => !!n))] : [];
    const who = clean(e.partyName) || (printed.length === 1 ? printed[0]! : '') || (fromStatement ? (narrationParts(e.narration, opts.ownName).party ?? partyFromNarration(e.narration) ?? '') : '');
    const legs = e.transferId ? byTransfer.get(e.transferId)! : [];
    const out = legs.find((l) => l.direction === 'out');
    const inn = legs.find((l) => l.direction === 'in');
    if (e.transferId && out && inn) {
      // Both sides of a transfer (bank → cash, or bank → bank) are in the list: one Contra, written once.
      if (seenTransfers.has(e.transferId)) continue;
      seenTransfers.add(e.transferId);
      const to = accountOf(inn);
      const from = accountOf(out);
      const ck = out.shortId || out.id;
      const tnote = [clean(e.narration), out.utr ? `UTR ${out.utr}` : ''].filter(Boolean).join(' · ') || 'Transfer';
      push([
        [ck, 'Contra', date, '', to, 'dr', amount, tnote, out.utr ?? ''],
        [ck, 'Contra', date, '', from, 'cr', amount, tnote, out.utr ?? ''],
      ]);
      continue;
    }
    if (e.bill) {
      // An invoice / note: the party owes / is owed the total; Sales / Purchases (or Fixed Assets) takes the taxable
      // value and the GST goes to its own ledgers. Money moves later, by the Receipt / Payment that settles the party.
      // A bill paid in cash (it says so) moved the money on the spot: Cash takes the party's place (cash sale / cash
      // purchase, as Tally books it), and the party is named in the narration.
      const b = e.bill;
      const spec = BILL_SPEC[b.kind];
      // A fixed asset is bought into its own ledger under Fixed Assets, named as the bill prints it (an existing ledger of
      // that name is reused): each asset is a line of the register, never pooled in one generic ledger.
      const assetName = b.kind === 'purchase' && b.asset ? clean(b.assetName) : '';
      if (b.kind === 'purchase' && b.asset && !assetName) {
        errors.push(`Entry ${key}: fixed asset bill does not print what the asset is — name the asset in Review: not posted`);
        continue;
      }
      // Books that keep one ledger per class ("Computers & Peripherals") take the asset into that class ledger when the
      // asset's own words leave no doubt which one (a laptop, a chair); otherwise the asset gets its own ledger.
      const faBooks = [...(opts.booksLedgers?.values() ?? [])].filter((l) => l.under === FIXED_ASSETS.under);
      const headLedger = assetName ? opts.booksLedgers?.get(assetName.toLowerCase()) ?? classLedgerFor(assetName, faBooks) ?? { name: assetName, under: FIXED_ASSETS.under } : returns(b.kind, spec.head);
      const party = e.isCash ? accountOf(e) : who || UNKNOWN_PARTY;
      if (!e.isCash) addLedger(party, party === UNKNOWN_PARTY ? 'Current Liabilities' : spec.partyGroup, party === UNKNOWN_PARTY || !/^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/.test(b.partyGstin ?? '') ? null : b.partyGstin);
      addLedger(headLedger.name, headLedger.under);
      const taxes = ([['cgst', b.cgstPaise], ['sgst', b.sgstPaise], ['igst', b.igstPaise], ['cess', b.cessPaise ?? null]] as const).filter(([, p]) => (p ?? 0) > 0) as ['cgst' | 'sgst' | 'igst' | 'cess', number][];
      // GST read as large as the bill cannot be right: never drop it into the head ledger (that would lose or invent
      // input credit) — the entry is held until a person corrects it.
      if (taxes.reduce((n, [, p]) => n + p, 0) >= e.amountPaise) {
        errors.push(`Entry ${key}: GST read (${rupees(taxes.reduce((n, [, p]) => n + p, 0))}) is not less than the bill total (${rupees(e.amountPaise)}) — correct the tax in Review: not posted`);
        continue;
      }
      const taxTotal = taxes.reduce((n, [, p]) => n + p, 0);
      if (b.reverseCharge && b.kind === 'purchase' && taxTotal > 0) {
        // Reverse charge: the supplier is owed the value without GST; the client pays the GST itself (a liability) and
        // takes the same GST as input credit. The printed total may or may not include the GST: both are read.
        const withTax = b.taxablePaise && Math.abs(e.amountPaise - b.taxablePaise - taxTotal) <= ROUND_OFF_LIMIT_PAISE;
        const owed = withTax ? e.amountPaise - taxTotal : e.amountPaise;
        const value = b.taxablePaise && b.taxablePaise > 0 ? b.taxablePaise : owed;
        const diff = owed - value;
        if (Math.abs(diff) > ROUND_OFF_LIMIT_PAISE) {
          errors.push(`Entry ${key}: reverse-charge bill — taxable ${rupees(value)} does not match the amount owed to the supplier (${rupees(owed)}). Correct it: not posted`);
          continue;
        }
        const rnote = [clean(e.caption), clean(e.narration), b.partyGstin ? `GSTIN ${b.partyGstin}` : '', 'GST on reverse charge'].filter(Boolean).join(' · ');
        const ref = b.billNo ?? '';
        const rlines: string[][] = [
          [key, spec.vtype, date, '', party, 'cr', rupees(owed), rnote, ref],
          [key, spec.vtype, date, '', headLedger.name, 'dr', rupees(value), rnote, ref],
        ];
        for (const [k, p] of taxes) {
          addLedger(spec.tax[k], 'Duties & Taxes');
          rlines.push([key, spec.vtype, date, '', spec.tax[k], 'dr', rupees(p), rnote, ref]);
        }
        addLedger(RCM_PAYABLE.name, RCM_PAYABLE.under);
        rlines.push([key, spec.vtype, date, '', RCM_PAYABLE.name, 'cr', rupees(taxTotal), rnote, ref]);
        if (diff !== 0) {
          addLedger(ROUND_OFF, 'Indirect Expenses');
          rlines.push([key, spec.vtype, date, '', ROUND_OFF, diff > 0 ? 'dr' : 'cr', rupees(Math.abs(diff)), rnote, ref]);
        }
        const before = count;
        push(rlines);
        if (count > before && !e.isCash && party !== UNKNOWN_PARTY && b.billNo) bills.push({ key, ledger: party, ref: b.billNo, method: 'new' });
        continue;
      }
      const taxable = b.taxablePaise && b.taxablePaise > 0 && b.taxablePaise + taxTotal <= e.amountPaise + Math.max(100, Math.abs(b.roundOffPaise ?? 0)) ? b.taxablePaise : e.amountPaise - taxTotal;
      const round = e.amountPaise - taxable - taxTotal; // printed round-off (a few paise / rupees)
      if (Math.abs(round) > ROUND_OFF_LIMIT_PAISE && round !== b.roundOffPaise) {
        errors.push(`Entry ${key}: taxable ${rupees(taxable)} + GST ${rupees(taxTotal)} = ${rupees(taxable + taxTotal)}, but the bill total is ${rupees(e.amountPaise)} — a ${rupees(Math.abs(round))} difference is not a round-off. Correct it in Review: not posted`);
        continue;
      }
      const side = (forParty: boolean) => (spec.partyDr === forParty ? 'dr' : 'cr');
      const cashWith = e.isCash && who ? `cash ${spec.partyGroup === 'Sundry Debtors' ? 'from' : 'to'} ${who}` : '';
      const bnote = [clean(e.caption), cashWith, clean(e.narration), b.partyGstin ? `GSTIN ${b.partyGstin}` : '', b.originalBillNo ? `against invoice ${b.originalBillNo}` : ''].filter(Boolean).join(' · ');
      const ref = b.billNo ?? '';
      const lines: string[][] = [
        [key, spec.vtype, date, '', party, side(true), amount, bnote, ref],
        [key, spec.vtype, date, '', headLedger.name, side(false), rupees(taxable), bnote, ref],
      ];
      for (const [k, p] of taxes) {
        addLedger(spec.tax[k], 'Duties & Taxes');
        lines.push([key, spec.vtype, date, '', spec.tax[k], side(false), rupees(p), bnote, ref]);
      }
      if (round !== 0) {
        addLedger(ROUND_OFF, 'Indirect Expenses');
        // A positive round-off sits with the head ledger; a negative one with the party.
        lines.push([key, spec.vtype, date, '', ROUND_OFF, round > 0 ? side(false) : side(true), rupees(Math.abs(round)), bnote, ref]);
      }
      const before = count;
      push(lines);
      if (count > before && !e.isCash && party !== UNKNOWN_PARTY) {
        // A return note settles the original invoice it prints, bill-wise; one without it stays on account (never
        // matched to an invoice by guess). A supplementary bill (debit note for an extra charge) is a bill of its own.
        if (b.originalBillNo && (b.kind === 'sale_return' || b.kind === 'purchase_return')) bills.push({ key, ledger: party, ref: b.originalBillNo, method: 'against' });
        else if (b.billNo && (b.kind === 'sale' || b.kind === 'purchase')) bills.push({ key, ledger: party, ref: b.billNo, method: 'new' });
      }
      continue;
    }

    // What the caption says the money was for: its purpose read first and checked against the attachment (company,
    // person, amounts left out — the ledger is never the recipient's or the company's name), else the caption itself.
    const said = e.purpose !== undefined ? e.purpose : e.caption;
    if (creditExpense(e)) {
      // An expense bill on credit: Dr the head it names, Cr the supplier. The bank payment (possibly less TDS) then
      // settles the supplier — the expense is never booked twice and no "bank not known" payment is made up.
      const word = !said ? knownHead(e.narration) : null;
      const head = own(headFromCaption(said, 'out') ?? (word && !TRADE_HEADS.has(KNOWN[word]!.name) ? KNOWN[word]! : DEFAULT_EXPENSE));
      addLedger(head.name, head.under);
      addLedger(who, 'Sundry Creditors');
      const jnote = [clean(e.caption), clean(e.narration)].filter(Boolean).join(' · ');
      push([...expenseLines(e, head, addLedger).map((l) => [key, 'Journal', date, '', l.ledger, 'dr', rupees(l.paise), jnote, '']), [key, 'Journal', date, '', who, 'cr', amount, jnote, '']]);
      continue;
    }
    const account = accountOf(e);
    // An expense bill names its own head ("Electricity", "Diesel"): used when no caption says otherwise.
    const billWord = !said && (e.source === 'bill' || e.expenseBill) && e.direction === 'out' ? knownHead(e.narration) : null;
    const billHead = billWord && !TRADE_HEADS.has(KNOWN[billWord]!.name) ? KNOWN[billWord]! : null;
    const captionHead = headFromCaption(said, e.direction) ?? billHead;
    const ownMoney = keepsOnParty(said);
    // An expense bill paid from the bank / in cash books its head; it never settles the party (the bill is not on credit).
    const isExpenseBill = !!e.expenseBill && e.direction === 'out';
    const settles = !captionHead && !ownMoney && !isExpenseBill ? knownParty(who, e.direction === 'out' ? 'supplier' : 'customer') : null;
    // A bank line's own narration (and a person's note added to it) can name the head; the parsed name cannot.
    const rule = !e.toLedger && !e.loan && !captionHead && !ownMoney && !settles && !isExpenseBill && fromStatement ? bankLineRule(e.narration, e.direction, e.amountPaise) : null;
    if (rule && 'cash' in rule) {
      // ATM / counter withdrawal or a cash deposit, seen only on the statement: a Contra with Cash.
      addLedger('Cash', 'Cash-in-Hand');
      const cnote = [clean(e.narration), e.utr ? `UTR ${e.utr}` : ''].filter(Boolean).join(' · ') || 'Cash';
      push(
        e.direction === 'out'
          ? [[key, 'Contra', date, '', 'Cash', 'dr', amount, cnote, e.utr ?? ''], [key, 'Contra', date, '', account, 'cr', amount, cnote, e.utr ?? '']]
          : [[key, 'Contra', date, '', account, 'dr', amount, cnote, e.utr ?? ''], [key, 'Contra', date, '', 'Cash', 'cr', amount, cnote, e.utr ?? '']],
      );
      continue;
    }
    if (e.loan) {
      // A loan movement split by the lender's own papers: never guessed from the bank line alone.
      const L = e.loan;
      const standard = `${clean(L.lender) || 'Term'} Loan A/c`;
      // The client's own ledger for this lender's loan ("ABC Finance Term Loan A/c"), when there is exactly one.
      const books = [...(opts.booksLedgers?.values() ?? [])];
      const theirs = !opts.standardNames && clean(L.lender) && !opts.booksLedgers?.has(standard.toLowerCase())
        ? books.filter((l) => /\bloans?\b|borrow/i.test(l.under) && !/advance|asset/i.test(l.under) && businessNameMatches(l.name.replace(/\b(term|business|working capital|secured|unsecured|vehicle)?\s*loans?\b.*$/i, ' ').trim(), clean(L.lender)))
        : [];
      const loanLedger = theirs.length === 1 ? theirs[0]!.name : standard;
      addLedger(loanLedger, theirs.length === 1 ? theirs[0]!.under : 'Loans (Liability)');
      const lnote = [clean(e.narration), e.utr ? `UTR ${e.utr}` : ''].filter(Boolean).join(' · ') || 'Loan';
      if (L.kind === 'emi') {
        const interest = L.interestPaise ?? 0;
        if (L.principalPaise + interest !== e.amountPaise) {
          errors.push(`Entry ${key}: EMI ${rupees(e.amountPaise)} ≠ principal ${rupees(L.principalPaise)} + interest ${rupees(interest)} from the loan schedule — check the schedule: not posted`);
          continue;
        }
        const lines = [[key, 'Payment', date, '', loanLedger, 'dr', rupees(L.principalPaise), lnote, e.utr ?? '']];
        if (interest) { const li = own(LOAN_INTEREST); addLedger(li.name, li.under); lines.push([key, 'Payment', date, '', li.name, 'dr', rupees(interest), lnote, e.utr ?? '']); }
        lines.push([key, 'Payment', date, '', account, 'cr', amount, lnote, e.utr ?? '']);
        push(lines);
      } else {
        const fee = L.feePaise ?? 0, gst = L.feeGstPaise ?? 0;
        if (e.amountPaise + fee + gst !== L.principalPaise) {
          errors.push(`Entry ${key}: credited ${rupees(e.amountPaise)} + fee ${rupees(fee)} + GST ${rupees(gst)} ≠ loan ${rupees(L.principalPaise)} — check the sanction letter: not posted`);
          continue;
        }
        const lines = [[key, 'Receipt', date, '', account, 'dr', amount, lnote, e.utr ?? '']];
        if (fee) { const lf = own(LOAN_FEE); addLedger(lf.name, lf.under); lines.push([key, 'Receipt', date, '', lf.name, 'dr', rupees(fee), lnote, '']); }
        if (gst && L.feeGstIgst) {
          // The lender is in another state (the sanction letter prints IGST).
          addLedger(INPUT_TAX.igst, 'Duties & Taxes');
          lines.push([key, 'Receipt', date, '', INPUT_TAX.igst, 'dr', rupees(gst), lnote, '']);
        } else if (gst) {
          const half = Math.floor(gst / 2);
          addLedger(INPUT_TAX.cgst, 'Duties & Taxes'); addLedger(INPUT_TAX.sgst, 'Duties & Taxes');
          lines.push([key, 'Receipt', date, '', INPUT_TAX.cgst, 'dr', rupees(half), lnote, ''], [key, 'Receipt', date, '', INPUT_TAX.sgst, 'dr', rupees(gst - half), lnote, '']);
        }
        lines.push([key, 'Receipt', date, '', loanLedger, 'cr', rupees(L.principalPaise), lnote, e.utr ?? '']);
        push(lines);
      }
      continue;
    }
    let target: { name: string; under: string };
    if (e.cashBook === 'ledger') {
      // A cash book's "To X" / "By X": X is a ledger — the client's own in Books, a standard head, or a known party.
      // Anything else is not guessed (it could be a party or an expense): held with the reason.
      const named = clean(e.caption);
      const inBooks = opts.booksLedgers?.get(named.toLowerCase());
      const word = knownHead(named);
      const party = knownParty(named, e.direction === 'out' ? 'supplier' : 'customer');
      const t = inBooks ?? (word ? own(KNOWN[word]!) : party ? { name: party, under: e.direction === 'out' ? 'Sundry Creditors' : 'Sundry Debtors' } : null);
      if (!t) {
        errors.push(`Entry ${key}: the cash book names "${named}", which is not a ledger in Books — create that ledger in Books (under its group) and it posts: not posted`);
        continue;
      }
      addLedger(t.name, t.under);
      const cnote = [clean(e.narration)].filter(Boolean).join(' · ');
      push(e.direction === 'out'
        ? [[key, 'Payment', date, '', t.name, 'dr', amount, cnote, ''], [key, 'Payment', date, '', account, 'cr', amount, cnote, '']]
        : [[key, 'Receipt', date, '', account, 'dr', amount, cnote, ''], [key, 'Receipt', date, '', t.name, 'cr', amount, cnote, '']]);
      continue;
    }
    const recordParty = e.payFor && who ? { name: knownParty(who, e.payFor.startsWith('customer') ? 'customer' : 'supplier') ?? who, under: e.payFor.startsWith('customer') ? 'Sundry Debtors' : 'Sundry Creditors' } : null;
    if (e.toLedger) target = e.toLedger; // a tax challan matched to this bank line: GST / TDS payable, advance tax
    else if (recordParty) target = recordParty; // a payment record names whose account it is on
    else if (captionHead) target = own(captionHead);
    else if (isExpenseBill && !ownMoney) target = DEFAULT_EXPENSE; // an expense bill whose words name no known head
    else if (settles) target = { name: settles, under: e.direction === 'out' ? 'Sundry Creditors' : 'Sundry Debtors' };
    else if (rule) target = own(rule.head);
    else if (fromStatement && learned.has(e.id)) {
      const l = learned.get(e.id)!;
      target = l.under === 'Sundry Debtors' || l.under === 'Sundry Creditors' ? l : own(l);
    }
    // A person named who the bank line was paid to / received from (Ledger → edit): that party's account.
    else if (fromStatement && clean(e.partyName)) target = { name: clean(e.partyName), under: e.direction === 'in' ? 'Sundry Debtors' : 'Sundry Creditors' };
    else if (fromStatement && !ownMoney) target = { name: UNKNOWN_PARTY, under: 'Current Liabilities' }; // explained later
    else if (e.direction === 'out' && paymentsAreExpenses && !ownMoney) target = DEFAULT_EXPENSE;
    else target = who ? { name: who, under: e.direction === 'in' ? 'Sundry Debtors' : 'Sundry Creditors' } : { name: UNKNOWN_PARTY, under: 'Current Liabilities' };
    // Salary paid from the bank when the Books run payroll: the payroll voucher already booked the salary expense and
    // owes it on Salary Payable, so the payment clears that liability instead of booking the expense a second time.
    // The head is matched by its words (Salary, Staff Salary, Wages…), not only the exact name "Salary".
    if (e.direction === 'out' && /expense/i.test(target.under) && /\b(salar(y|ies)|wages?|payroll)\b/i.test(target.name)) {
      const payable = ['salary payable', 'salaries payable', 'salary payable a/c', 'wages payable', 'outstanding salary'].map((n) => opts.booksLedgers?.get(n)).find(Boolean);
      if (payable) target = payable;
      else if (opts.runsPayroll) target = { name: 'Salary Payable', under: 'Current Liabilities' };
    }
    addLedger(target.name, target.under);
    const named = target.name !== who && who ? `${e.direction === 'out' ? 'paid to' : 'received from'} ${who}` : '';
    const note = [clean(e.caption), named, clean(e.narration), e.utr ? `UTR ${e.utr}` : ''].filter(Boolean).join(' · ');
    const before = count;
    const drLines = e.direction === 'out' && /expense/i.test(target.under) ? expenseLines(e, target, addLedger) : [{ ledger: target.name, paise: e.amountPaise }];
    push(
      e.direction === 'out'
        ? [...drLines.map((l) => [key, 'Payment', date, '', l.ledger, 'dr', rupees(l.paise), note, e.utr ?? '']), [key, 'Payment', date, '', account, 'cr', amount, note, e.utr ?? '']]
        : [[key, 'Receipt', date, '', account, 'dr', amount, note, e.utr ?? ''], [key, 'Receipt', date, '', target.name, 'cr', amount, note, e.utr ?? '']],
    );
    const onParty = target.under === 'Sundry Debtors' || target.under === 'Sundry Creditors';
    if (count > before && onParty) {
      const advance = e.payFor === 'customer_advance' || e.payFor === 'supplier_advance' || (!e.againstBill && ownMoney && /advance/i.test(said ?? ''));
      if (advance) bills.push({ key, ledger: target.name, ref: `ADV-${key}`, method: 'advance' });
      else if (e.againstBill) bills.push({ key, ledger: target.name, ref: e.againstBill, method: 'against' });
      // else: on account — the party's balance moves, no invoice is marked as settled by guess
    }
  }

  const ledgerRows = [...ledgers.values()].sort((a, b) => a.under.localeCompare(b.under) || a.name.localeCompare(b.name)).map((l) => [l.name, l.under, '0', 'dr', l.gstin ?? '', '', '']);
  return { vouchers: rows, ledgers: ledgerRows, voucherCount: count, errors, bills };
}

export function downloadCsv(filename: string, csv: string) {
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
