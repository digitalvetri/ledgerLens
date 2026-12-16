/**
 * §5.5 bill / invoice normalisation. The model returns strings exactly as printed; every amount and date is parsed
 * here with money.ts / dates.ts, never by the model.
 */
import { parseInrToPaise } from '../money';
import { parseUpiDate } from '../dates';
import { isValidUtr, normalizeUtr } from '../utr';
import type { BillPayMode, BillRaw } from './schema';

export interface NormalizedBill {
  /** parsed total_amount; when the model gave no total but exactly one distinct total was seen, that one */
  amountPaise: number | null;
  /** bill date, or the message time when the bill date is missing/unreadable (then `dateFromMessage`) */
  txnAt: Date | null;
  dateFromMessage: boolean;
  partyName: string | null;
  merchantGstin: string | null;
  billNo: string | null;
  payMode: BillPayMode | 'unknown';
  cardLast4: string | null;
  /** printed UPI reference, only when it is a valid 12-digit UTR */
  utr: string | null;
  /** distinct parsed amounts of `totals_seen`, in the order printed */
  totalsSeenPaise: number[];
  /**
   * Several different totals and no clear grand total: ≥ 2 distinct `totals_seen` values AND
   * (total_amount is missing/unreadable OR total_amount is not one of them).
   */
  multiTotal: boolean;
  /** inflow when the merchant is the client itself (its own sales invoice), else outflow */
  direction: 'inflow' | 'outflow';
  /**
   * sale: the client is the seller (party = the buyer); purchase: the client is the buyer named on the bill (party = the
   * seller); expense: a bill not made out to the client (shop receipt, fuel slip…). Found by GSTIN, else by name.
   */
  billKind: 'sale' | 'purchase' | 'expense';
  /** the other side's GSTIN (buyer on a sale, seller on a purchase / expense) */
  partyGstin: string | null;
  taxablePaise: number | null;
  cgstPaise: number | null;
  sgstPaise: number | null;
  igstPaise: number | null;
  /** written by hand: always checked by a person (Review) */
  handwritten: boolean;
}

const gstinOf = (v: string | null | undefined) => {
  const g = (v ?? '').replace(/\s+/g, '').toUpperCase();
  return /^\d{2}[A-Z0-9]{13}$/.test(g) ? g : null;
};

/** Legal-form and filler words ignored when comparing business names. */
const NAME_NOISE = new Set([
  'm', 's', 'ms', 'messrs', 'the', 'and', 'co', 'company', 'pvt', 'private', 'ltd', 'limited', 'llp', 'inc', 'corp',
  'corporation', 'traders', 'trading', 'enterprises', 'enterprise', 'agencies', 'agency', 'sons', 'opc', 'firm',
]);

function nameTokens(name: string): { all: string[]; core: string[] } {
  const all = name
    .normalize('NFKC')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  return { all, core: all.filter((t) => !NAME_NOISE.has(t)) };
}

/**
 * Fuzzy business-name match: case, punctuation and common suffixes (pvt ltd, traders, & co, …) are ignored, then
 * |shared tokens| / max(|a|, |b|) ≥ 0.6. "Ravi Textiles Pvt. Ltd." ≈ "RAVI TEXTILES"; "Ravi Stores" ≠ "Ravi Textiles".
 */
export function businessNameMatches(a: string | null | undefined, b: string | null | undefined, minOverlap = 0.6): boolean {
  if (!a || !b) return false;
  const ta = nameTokens(a), tb = nameTokens(b);
  // If a name is nothing but noise words ("Traders & Co"), compare the full token lists instead.
  const xa = ta.core.length ? ta.core : ta.all;
  const xb = tb.core.length ? tb.core : tb.all;
  if (!xa.length || !xb.length) return false;
  if (xa.join('') === xb.join('') || ta.all.join('') === tb.all.join('')) return true; // "RaviTextiles" vs "Ravi Textiles"
  const sa = new Set(xa), sb = new Set(xb);
  let shared = 0;
  for (const t of sa) if (sb.has(t)) shared++;
  return shared / Math.max(sa.size, sb.size) >= minOverlap;
}

/**
 * Whether a name on a document is the client's. A firm often adds its own note to a client's name in brackets
 * ("Ravi Textiles (Coimbatore)", "… (old GSTIN)"), which the client's own documents never carry: the name is
 * compared with and without that trailing note.
 */
export function clientNameMatches(docName: string | null | undefined, clientName: string | null | undefined): boolean {
  if (businessNameMatches(docName, clientName)) return true;
  const bare = (clientName ?? '').replace(/\s*\([^()]*\)\s*$/, '').trim();
  return !!bare && bare !== (clientName ?? '').trim() && businessNameMatches(docName, bare);
}

export function normalizeBill(
  bill: BillRaw | null | undefined,
  ctx: { messageTs: Date; tz: string; clientName?: string | null; clientGstin?: string | null },
): NormalizedBill {
  const totals: number[] = [];
  for (const t of bill?.totals_seen ?? []) {
    const p = parseInrToPaise(t);
    if (p != null && !totals.includes(p)) totals.push(p);
  }
  const total = parseInrToPaise(bill?.total_amount);
  const multiTotal = totals.length >= 2 && (total == null || !totals.includes(total));
  const amountPaise = total ?? (totals.length === 1 ? totals[0]! : null);

  const parsedDate = parseUpiDate(bill?.bill_date, ctx.tz, ctx.messageTs);
  const utrNorm = normalizeUtr(bill?.upi_ref);
  const cardDigits = (bill?.card_last4 ?? '').replace(/\D/g, '');
  const seller = bill?.merchant_name ?? null;
  const buyer = bill?.buyer_name ?? null;
  const sellerGstin = gstinOf(bill?.merchant_gstin);
  const buyerGstin = gstinOf(bill?.buyer_gstin);
  const clientGstin = gstinOf(ctx.clientGstin);
  // Who is the client on this bill? GSTIN is exact; the name is the fallback.
  const isClient = (name: string | null, gstin: string | null) => (clientGstin && gstin ? gstin === clientGstin : businessNameMatches(name, ctx.clientName));
  const clientSells = isClient(seller, sellerGstin);
  const clientBuys = !clientSells && isClient(buyer, buyerGstin);
  const billKind: NormalizedBill['billKind'] = clientSells ? 'sale' : clientBuys ? 'purchase' : 'expense';
  const partyName = billKind === 'sale' ? buyer : seller;
  const money = (v: string | null | undefined) => parseInrToPaise(v) ?? null;

  return {
    amountPaise,
    txnAt: parsedDate ?? ctx.messageTs,
    dateFromMessage: !parsedDate,
    partyName,
    merchantGstin: bill?.merchant_gstin ? bill.merchant_gstin.replace(/\s+/g, '').toUpperCase() : null,
    billKind,
    partyGstin: billKind === 'sale' ? buyerGstin : sellerGstin,
    taxablePaise: money(bill?.taxable_value),
    cgstPaise: money(bill?.cgst),
    sgstPaise: money(bill?.sgst),
    igstPaise: money(bill?.igst),
    billNo: bill?.bill_no ?? null,
    payMode: bill?.pay_mode_printed ?? (bill?.handwritten && (billKind === 'expense' || !partyName) ? 'cash' : 'unknown'),
    cardLast4: cardDigits.length >= 4 ? cardDigits.slice(-4) : null,
    utr: utrNorm && isValidUtr(utrNorm) ? utrNorm : null,
    totalsSeenPaise: totals,
    multiTotal,
    direction: billKind === 'sale' ? 'inflow' : 'outflow',
    handwritten: bill?.handwritten ?? false,
  };
}

/**
 * Overall confidence of a bill read — the weakest critical field decides: the total (field_confidence.amount) and,
 * when a bill date was read, the date (field_confidence.txn_datetime). Same role as Normalized.overallConfidence.
 */
export function billOverallConfidence(b: NormalizedBill, fieldConfidence: Record<string, number>): number {
  const crit = [fieldConfidence.amount ?? 0];
  if (!b.dateFromMessage) crit.push(fieldConfidence.txn_datetime ?? 0);
  return Math.round(Math.min(...crit) * 1000) / 1000;
}
