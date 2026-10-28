import { localDayNumber, DEFAULT_TZ } from './dates';
import { isValidUtr, normalizeUtr } from './utr';

export interface ReconTxn {
  id: string;
  utr: string | null;
  amountPaise: number;
  txnAt: Date | null;
  direction: 'outflow' | 'inflow' | 'unknown';
}
export interface ReconLine {
  id: string;
  extractedUtr: string | null;
  refNo: string | null;
  postedAt: Date;
  debitPaise: number;
  creditPaise: number;
}
export interface ReconMatch {
  transactionId: string;
  bankLineId: string;
  method: 'utr' | 'amount_date';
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

/**
 * §10 three-pass matcher.
 *   Pass 1  exact UTR (bank extracted_utr or ref_no == txn.utr)
 *   Pass 2  same amount, |calendar-day diff| ≤ 1 (tz), compatible direction, and the candidate is unique
 *           from both sides (one txn ↔ one line). Lines/txns whose UTRs are both known and differ never pair.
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
    const l = byUtr.get(t.utr)?.find((c) => !usedL.has(c.id));
    if (!l) continue;
    matches.push({ transactionId: t.id, bankLineId: l.id, method: 'utr' });
    usedT.add(t.id);
    usedL.add(l.id);
  }

  // Pass 2
  const restT = txns.filter((t) => !usedT.has(t.id) && t.txnAt && t.amountPaise > 0);
  const restL = lines.filter((l) => !usedL.has(l.id));
  const lineDay = new Map(restL.map((l) => [l.id, localDayNumber(l.postedAt, tz)]));
  const candT = new Map<string, string[]>();
  const candL = new Map<string, string[]>();
  for (const t of restT) {
    const tDay = localDayNumber(t.txnAt!, tz);
    for (const l of restL) {
      const amt = directionOk(t, l);
      if (amt !== t.amountPaise) continue;
      if (Math.abs(lineDay.get(l.id)! - tDay) > 1) continue;
      const lu = utrsOf.get(l.id)!;
      if (t.utr && lu.size > 0 && !lu.has(t.utr)) continue;
      candT.set(t.id, [...(candT.get(t.id) ?? []), l.id]);
      candL.set(l.id, [...(candL.get(l.id) ?? []), t.id]);
    }
  }
  for (const t of restT) {
    const c = candT.get(t.id);
    if (c?.length !== 1) continue;
    const l = c[0]!;
    if (candL.get(l)?.length !== 1) continue;
    matches.push({ transactionId: t.id, bankLineId: l, method: 'amount_date' });
    usedT.add(t.id);
    usedL.add(l);
  }

  return {
    matches,
    txnUnmatched: txns.filter((t) => !usedT.has(t.id)).map((t) => t.id),
    linesUnmatched: lines.filter((l) => !usedL.has(l.id)).map((l) => l.id),
  };
}
