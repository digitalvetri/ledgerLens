import { localDayNumber, DEFAULT_TZ } from './dates';
import { isValidUtr, normalizeUtr } from './utr';

export interface ReconTxn {
  id: string;
  utr: string | null;
  amountPaise: number;
  txnAt: Date | null;
  direction: 'outflow' | 'inflow' | 'unknown';
  /** 'card' widens the pass-2 window to ±2 days (card settlement lag). */
  payMode?: 'cash' | 'upi' | 'card' | 'bank_transfer' | 'cheque' | 'unknown' | null;
  /** Last 4 digits of the card on a bill; a bank narration containing them is a strong pass-2 signal. */
  cardLast4?: string | null;
  /** Known account: may only match lines on the same account (or lines with no account). Null = any. */
  accountId?: string | null;
  /** The cheque number of a cheque the client gave (6 digits): its bank line may come weeks later. */
  chequeNo?: string | null;
  /** The bank's own reference printed on the proof (an NEFT number): the same one on a bank line is that payment. */
  refNo?: string | null;
  /** The other person of the payment: tells apart lines of the same amount and day. */
  partyName?: string | null;
  /** A sales or purchase invoice, not a payment: money for it often comes weeks later, and a payment proof goes first. */
  invoice?: boolean;
}
export interface ReconLine {
  id: string;
  extractedUtr: string | null;
  refNo: string | null;
  postedAt: Date;
  debitPaise: number;
  creditPaise: number;
  narration?: string;
  accountId?: string | null;
}
export interface ReconMatch {
  transactionId: string;
  bankLineId: string;
  method: 'utr' | 'amount_date';
  /** The matched line's account (present only when the line carries an accountId field). */
  accountId?: string | null;
}
export interface ReconResult {
  matches: ReconMatch[];
  /** "Screenshot not in bank" (RED) */
  txnUnmatched: string[];
  /** "Bank entry without screenshot" (AMBER) */
  linesUnmatched: string[];
}

const lineUtrs = (l: ReconLine) => {
  const out = new Set<string>();
  if (l.extractedUtr && isValidUtr(l.extractedUtr)) out.add(l.extractedUtr);
  const ref = normalizeUtr(l.refNo);
  if (ref && isValidUtr(ref)) out.add(ref);
  return out;
};

function directionOk(t: ReconTxn, l: ReconLine): number | null {
  // returns the line amount that applies to this txn direction, or null
  if (t.direction === 'outflow') return l.debitPaise > 0 ? l.debitPaise : null;
  if (t.direction === 'inflow') return l.creditPaise > 0 ? l.creditPaise : null;
  return l.debitPaise > 0 ? l.debitPaise : l.creditPaise > 0 ? l.creditPaise : null;
}

function accountOk(t: ReconTxn, l: ReconLine): boolean {
  return !t.accountId || !l.accountId || t.accountId === l.accountId;
}

function narrationHasLast4(t: ReconTxn, l: ReconLine): boolean {
  const c = t.cardLast4?.trim();
  if (!c || !/^\d{4}$/.test(c) || !l.narration) return false;
  return new RegExp(`(?<!\\d)${c}(?!\\d)`).test(l.narration);
}

const GENERIC = new Set(['bank', 'payment', 'transfer', 'stores', 'store', 'traders', 'trading', 'enterprises', 'enterprise', 'agencies', 'agency', 'services', 'private', 'limited', 'company', 'india', 'shop', 'mart', 'from', 'cash', 'imps', 'neft', 'rtgs']);
const nameWords = (s: string | null | undefined) => String(s ?? '').toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 4 && !GENERIC.has(w));
/** The bank writes names cut short ("THUSHYAN" for Thushyanthan): one word starts with the other, four letters or more. */
function namedIn(t: ReconTxn, l: ReconLine): boolean {
  const ls = nameWords(l.narration);
  return nameWords(t.partyName).some((w) => ls.some((x) => w.startsWith(x) || x.startsWith(w)));
}

const squash = (s: string | null | undefined) => String(s ?? '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z]/g, '');
/** The whole name of the party is in the bank's line (however it is spaced), or as much of a long name as the bank prints. */
const fullyNamed = (party: string, narration: string) => party.length >= 6 && (narration.includes(party) || (party.length > 20 && narration.includes(party.slice(0, 20))));
/** Days a customer's (or our) payment of an invoice is looked for after the invoice. */
export const INVOICE_WINDOW_DAYS = 120;
/** Days our payment may go before the supplier's bill (paid when ordered, billed when sent). */
export const PAID_BEFORE_DAYS = 7;

function mk(t: ReconTxn, l: ReconLine, method: ReconMatch['method']): ReconMatch {
  const m: ReconMatch = { transactionId: t.id, bankLineId: l.id, method };
  if (l.accountId !== undefined) m.accountId = l.accountId;
  return m;
}

/**
 * §10 three-pass matcher.
 *   Pass 1  exact UTR (bank extracted_utr or ref_no == txn.utr)
 *   Pass 2  same amount, |calendar-day diff| ≤ 1 (≤ 2 for payMode 'card') in tz, compatible direction, and the
 *           candidate is unique from both sides (one txn ↔ one line). Lines/txns whose UTRs are both known and
 *           differ never pair. Strong first: a txn with cardLast4 whose candidates include exactly one line whose
 *           narration contains those digits (and no other card txn claims that line) takes it regardless of
 *           other same-amount candidates.
 *           Then a txn whose other person is named in exactly one candidate line, which names no other candidate txn.
 *   Accounts: a txn with accountId only pairs with lines on that account or with no account (all passes).
 *           Payment proofs are paired before invoices; an invoice never takes a line that names another party.
 *   Pass 2b an invoice of exactly the line's amount, up to 120 days older, whose party the line names in full.
 *   Pass 2c what is left: a supplier's bill dated up to 7 days after our payment, when it is the only one of that party and amount
 *           anywhere near and no other line could be its payment.
 *   Pass 3  leftovers on both sides.
 */
export function matchTransactions(txns: ReconTxn[], lines: ReconLine[], tz = DEFAULT_TZ): ReconResult {
  const matches: ReconMatch[] = [];
  const usedT = new Set<string>();
  const usedL = new Set<string>();

  // Pass 1
  const byUtr = new Map<string, ReconLine[]>();
  const utrsOf = new Map<string, Set<string>>();
  for (const l of lines) {
    const u = lineUtrs(l);
    utrsOf.set(l.id, u);
    for (const x of u) byUtr.set(x, [...(byUtr.get(x) ?? []), l]);
  }
  for (const t of txns) {
    if (!t.utr) continue;
    const l = byUtr.get(t.utr)?.find((c) => !usedL.has(c.id) && accountOk(t, c));
    if (!l) continue;
    matches.push(mk(t, l, 'utr'));
    usedT.add(t.id);
    usedL.add(l.id);
  }

  // Pass 1a: the bank's reference (letters and digits, e.g. an NEFT number) and the amount are the same.
  const ref = (s: string | null | undefined) => { const r = String(s ?? '').replace(/[^a-z0-9]/gi, '').toUpperCase(); return r.length >= 10 && /\d{6}/.test(r) ? r : null; };
  for (const t of txns) {
    const r = usedT.has(t.id) ? null : ref(t.refNo);
    if (!r) continue;
    const hits = lines.filter((l) => !usedL.has(l.id) && ref(l.refNo) === r && accountOk(t, l) && directionOk(t, l) === t.amountPaise);
    if (hits.length !== 1) continue;
    matches.push(mk(t, hits[0]!, 'utr'));
    usedT.add(t.id);
    usedL.add(hits[0]!.id);
  }

  // Pass 1b: a cheque the client gave, presented later: its number in the bank line, the same amount, presented on or
  // after the day it was given and within 90 days; one cheque ↔ one line.
  {
    const chqT = txns.filter((t) => !usedT.has(t.id) && t.chequeNo && /^\d{6}$/.test(t.chequeNo) && t.txnAt && t.amountPaise > 0);
    const pairs = new Map<string, string[]>(), claims = new Map<string, number>();
    for (const t of chqT) {
      const tDay = localDayNumber(t.txnAt!, tz);
      const hits = lines.filter((l) => {
        if (usedL.has(l.id) || !accountOk(t, l) || directionOk(t, l) !== t.amountPaise) return false;
        const d = localDayNumber(l.postedAt, tz) - tDay;
        return d >= -1 && d <= 90 && new RegExp(`(^|\\D)${t.chequeNo}(\\D|$)`).test(`${l.refNo ?? ''} ${l.narration ?? ''}`);
      });
      pairs.set(t.id, hits.map((l) => l.id));
      for (const l of hits) claims.set(l.id, (claims.get(l.id) ?? 0) + 1);
    }
    for (const t of chqT) {
      const hits = pairs.get(t.id) ?? [];
      if (hits.length !== 1 || claims.get(hits[0]!) !== 1) continue;
      usedT.add(t.id); usedL.add(hits[0]!);
      matches.push(mk(t, lines.find((l) => l.id === hits[0])!, 'amount_date'));
    }
  }

  // The invoice parties each line names in full; a name inside a longer one that is also there ("Murugan" in "Sakthi
  // Murugan Traders") is not the one meant.
  const invoiceNames = [...new Set(txns.filter((t) => t.invoice).map((t) => squash(t.partyName)))];
  const namedBy = new Map(lines.map((l) => {
    const n = squash(l.narration), hit = invoiceNames.filter((p) => fullyNamed(p, n));
    return [l.id, hit.filter((p) => !hit.some((q) => q !== p && q.includes(p)))];
  }));
  const namesAnother = (t: ReconTxn, l: ReconLine) => { const n = namedBy.get(l.id)!; return n.length > 0 && !n.includes(squash(t.partyName)); };

  // Pass 2: payment proofs first, then invoices.
  for (const invoices of [false, true]) {
    const restT = txns.filter((t) => !!t.invoice === invoices && !usedT.has(t.id) && t.txnAt && t.amountPaise > 0);
    const restL = lines.filter((l) => !usedL.has(l.id));
    const lineDay = new Map(restL.map((l) => [l.id, localDayNumber(l.postedAt, tz)]));
    const lineById = new Map(restL.map((l) => [l.id, l]));
    const candT = new Map<string, string[]>();
    const candL = new Map<string, string[]>();
    for (const t of restT) {
      const tDay = localDayNumber(t.txnAt!, tz);
      const dayWindow = t.payMode === 'card' ? 2 : 1;
      for (const l of restL) {
        if (!accountOk(t, l)) continue;
        const amt = directionOk(t, l);
        if (amt !== t.amountPaise) continue;
        if (Math.abs(lineDay.get(l.id)! - tDay) > dayWindow) continue;
        if (invoices && namesAnother(t, l)) continue;
        const lu = utrsOf.get(l.id)!;
        if (t.utr && lu.size > 0 && !lu.has(t.utr)) continue;
        candT.set(t.id, [...(candT.get(t.id) ?? []), l.id]);
        candL.set(l.id, [...(candL.get(l.id) ?? []), t.id]);
      }
    }
    // Strong: card last-4 in the bank narration.
    const strong = new Map<string, string>(); // txn → line
    const strongClaims = new Map<string, number>(); // line → number of txns claiming it
    for (const t of restT) {
      if (!t.cardLast4) continue;
      const hits = (candT.get(t.id) ?? []).filter((id) => narrationHasLast4(t, lineById.get(id)!));
      if (hits.length !== 1) continue;
      strong.set(t.id, hits[0]!);
      strongClaims.set(hits[0]!, (strongClaims.get(hits[0]!) ?? 0) + 1);
    }
    for (const t of restT) {
      const l = strong.get(t.id);
      if (!l || strongClaims.get(l) !== 1) continue;
      matches.push(mk(t, lineById.get(l)!, 'amount_date'));
      usedT.add(t.id);
      usedL.add(l);
    }
    // Same amount and day, told apart by the person: one line names them, and no other payment of that person claims it.
    const byName = restT.filter((t) => !usedT.has(t.id)).map((t) => ({ t, hits: (candT.get(t.id) ?? []).filter((id) => !usedL.has(id) && namedIn(t, lineById.get(id)!)) }));
    const nameClaims = new Map<string, number>();
    for (const { hits } of byName) for (const id of hits) nameClaims.set(id, (nameClaims.get(id) ?? 0) + 1);
    for (const { t, hits } of byName) {
      if (hits.length !== 1 || nameClaims.get(hits[0]!) !== 1) continue;
      matches.push(mk(t, lineById.get(hits[0]!)!, 'amount_date'));
      usedT.add(t.id);
      usedL.add(hits[0]!);
    }
    // Unique from both sides, ignoring only what the strong step took (no cascading).
    const strongT = new Set(usedT);
    const strongL = new Set(usedL);
    const free = (ids: string[] | undefined, taken: Set<string>) => (ids ?? []).filter((x) => !taken.has(x));
    for (const t of restT) {
      if (usedT.has(t.id)) continue;
      const c = free(candT.get(t.id), strongL);
      if (c.length !== 1) continue;
      const l = c[0]!;
      if (free(candL.get(l), strongT).length !== 1) continue;
      matches.push(mk(t, lineById.get(l)!, 'amount_date'));
      usedT.add(t.id);
      usedL.add(l);
    }
  }

  // Pass 2b: an invoice paid later. The oldest open one of that amount is taken, lines in date order.
  const open = txns.filter((t) => t.invoice && !usedT.has(t.id) && t.txnAt && t.amountPaise > 0 && t.direction !== 'unknown').sort((x, y) => x.txnAt!.getTime() - y.txnAt!.getTime());
  for (const l of lines.filter((x) => !usedL.has(x.id)).sort((x, y) => x.postedAt.getTime() - y.postedAt.getTime())) {
    const named = namedBy.get(l.id)!;
    if (named.length !== 1) continue;
    const t = open.find((x) => {
      if (usedT.has(x.id) || squash(x.partyName) !== named[0] || !accountOk(x, l) || directionOk(x, l) !== x.amountPaise) return false;
      const late = localDayNumber(l.postedAt, tz) - localDayNumber(x.txnAt!, tz);
      return late >= -1 && late <= INVOICE_WINDOW_DAYS;
    });
    if (!t) continue;
    matches.push(mk(t, l, 'amount_date'));
    usedT.add(t.id);
    usedL.add(l.id);
  }

  // Pass 2c: paid a few days before the invoice. Only when nothing else fits either side.
  const free = lines.filter((l) => !usedL.has(l.id) && namedBy.get(l.id)!.length === 1);
  const fits = (x: ReconTxn, l: ReconLine) => {
    // A customer's money before the invoice may be for older dues: only our own payments.
    if (x.direction !== 'outflow' || usedT.has(x.id) || squash(x.partyName) !== namedBy.get(l.id)![0] || !accountOk(x, l) || directionOk(x, l) !== x.amountPaise) return false;
    const early = localDayNumber(x.txnAt!, tz) - localDayNumber(l.postedAt, tz);
    return early > 1 && early <= PAID_BEFORE_DAYS;
  };
  const early = free.map((l) => ({ l, hits: open.filter((x) => fits(x, l)) })).filter(({ hits }) => hits.length === 1);
  for (const { l, hits } of early) {
    const t = hits[0]!;
    if (early.filter((o) => o.hits[0] === t).length !== 1) continue;
    matches.push(mk(t, l, 'amount_date'));
    usedT.add(t.id);
    usedL.add(l.id);
  }

  return {
    matches,
    txnUnmatched: txns.filter((t) => !usedT.has(t.id)).map((t) => t.id),
    linesUnmatched: lines.filter((l) => !usedL.has(l.id)).map((l) => l.id),
  };
}
