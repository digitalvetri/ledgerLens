/**
 * A cash book / cash register (Excel / CSV) → its receipts and payments, with the opening and closing cash.
 * Layouts read: Date | Particulars | Receipts | Payments [| Balance]; Date | Particulars | Amount | Dr/Cr (or Type)
 * [| Balance]; and the two-sided book (receipts on the left, payments on the right). A blank date repeats the one above.
 * Pure: the checks (balance column, cash never below zero) are in cashBookChecks; nothing is posted here.
 */
import { invoiceDate } from './invoice-rows';
import { parseInrToPaise } from './money';

export interface CashRow {
  row: number;
  date: string | null;
  particulars: string;
  /** who the cash went to / came from, when the particulars say ("paid to X", "received from X") */
  party: string | null;
  /** what it was for, without the party ("tea", "rent", "cash sale") */
  purpose: string;
  /** "To X" / "By X" (Tally style): X is a ledger's name — a party or a head; Books decides from its own ledgers */
  named: boolean;
  direction: 'in' | 'out';
  amountPaise: number;
  /** the printed running balance after this row, if the book has one */
  balancePaise: number | null;
  /** cash withdrawn from / deposited into the bank: recorded from the bank statement, not here */
  transfer: boolean;
}

export interface CashBookRead { rows: CashRow[]; openingPaise: number | null; closingPrintedPaise: number | null; hasBalance: boolean; missing: string | null }

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9/ ]+/g, ' ').replace(/\s+/g, ' ').trim();
const OPENING = /opening|\bb ?\/ ?f\b|brought forward|balance b ?\/ ?d|\bbf\b/i;
const CLOSING = /closing|\bc ?\/ ?f\b|carried forward|balance c ?\/ ?d|\bcf\b/i;
const TRANSFER = /withdrawn|withdrawal|\batm\b|cash (deposit|deposited)|deposited (in|into|to) (the )?bank|(from|to|into) (the )?bank|\bself\b|\bcontra\b/i;

function isoDate(v: string): string | null {
  const t = v.trim();
  if (/^\d{5}$/.test(t)) return new Date(Date.UTC(1899, 11, 30) + Number(t) * 86_400_000).toISOString().slice(0, 10);
  const dmy = invoiceDate(t.replace(/T.*$/, ''));
  if (!dmy) return null;
  const [d, m, y] = dmy.split('/');
  return `${y}-${m}-${d}`;
}
const paise = (v: string) => (v.trim() ? parseInrToPaise(v.replace(/\b(dr|cr)\b/gi, '')) : null);

/** "Paid to Ramco Cotton for yarn" → party Ramco Cotton, purpose "yarn"; "Tea expenses" → no party. */
export function splitParticulars(text: string): { party: string | null; purpose: string; named: boolean } {
  const t = text.replace(/\s+/g, ' ').trim();
  const m = t.match(/^(?:(?:cash )?(?:paid|payment|pymt|given|sent)\s+to|(?:cash )?(?:received|recd|rcvd|receipt|collected)\s+from)\s+(.+?)(?:\s+(?:for|towards|against|being)\s+(.+))?$/i);
  if (m) return { party: m[1]!.trim(), purpose: (m[2] ?? '').trim(), named: false };
  const tally = t.match(/^(?:to|by)\s+(.+)$/i);
  if (tally) return { party: null, purpose: tally[1]!.trim(), named: true };
  // A shop's or firm's name alone ("Murugan Hardwares") is who was paid, not what for.
  if (/^(?!(?:purchases?|bought|bill|for|site|office|shop|consumable)\b)[a-z&.' ]+ (hardwares?|traders|trading co|enterprises?|agenc(?:y|ies)|stores|mart|plywoods?|electricals|industries|(?:pvt|private)(?: ltd| limited)?|ltd|llp)\.?$/i.test(t)) return { party: t, purpose: '', named: false };
  return { party: null, purpose: t, named: false };
}

type Col = 'date' | 'part' | 'in' | 'out' | 'amount' | 'type' | 'balance';
const COLS: [Col, RegExp][] = [
  ['balance', /balance|closing|running/],
  ['date', /date/],
  ['in', /^receipts?( amount| rs)?$|^cash in$|^in$|^inflow|^debit$|^dr( amount)?$|^received$/],
  ['out', /^payments?( amount| rs)?$|^cash out$|^out$|^outflow|^credit$|^cr( amount)?$|^paid$/],
  ['type', /^type$|dr ?\/ ?cr|^nature$|in ?\/ ?out|receipt ?\/ ?payment/],
  ['amount', /amount|^rs\.?$|^inr$|^value$/],
  ['part', /particular|description|narration|details|head|account|ledger|remark|name/],
];

export function readCashBook(rows: string[][]): CashBookRead {
  for (let i = 0; i < Math.min(rows.length, 25); i++) {
    const cells = (rows[i] ?? []).map((c) => norm(String(c ?? '')));
    // Two-sided book: two Date columns, each with its own Particulars and Amount.
    const dates = cells.flatMap((h, c) => (/date/.test(h) ? [c] : []));
    if (dates.length === 2) {
      const side = (from: number, to: number) => {
        const part = cells.findIndex((h, c) => c > from && c < to && COLS.find(([k]) => k === 'part')![1].test(h));
        const amt = cells.findIndex((h, c) => c > from && c < to && /amount|^rs|receipts?|payments?/.test(h));
        return part > 0 && amt > 0 ? { date: from, part, amt } : null;
      };
      const left = side(dates[0]!, dates[1]!), right = side(dates[1]!, cells.length);
      if (left && right) return twoSided(rows, i, left, right);
    }
    const m: Partial<Record<Col, number>> = {};
    cells.forEach((h, c) => {
      if (!h) return;
      const hit = COLS.find(([k, re]) => m[k] == null && re.test(h));
      if (hit) m[hit[0]] = c;
    });
    if (m.date != null && m.part != null && ((m.in != null && m.out != null) || (m.amount != null && m.type != null))) return oneSided(rows, i, m);
  }
  return { rows: [], openingPaise: null, closingPrintedPaise: null, hasBalance: false, missing: 'a heading row with Date, Particulars and Receipts + Payments columns (or Amount + Dr/Cr)' };
}

function make(row: number, date: string | null, particulars: string, direction: 'in' | 'out', amountPaise: number, balancePaise: number | null): CashRow {
  const { party, purpose, named } = splitParticulars(particulars);
  return { row, date, particulars, party, purpose, named, direction, amountPaise, balancePaise, transfer: TRANSFER.test(particulars) };
}

function oneSided(rows: string[][], header: number, m: Partial<Record<Col, number>>): CashBookRead {
  const at = (r: string[], k: Col) => (m[k] == null ? '' : String(r[m[k]!] ?? '').trim());
  const out: CashRow[] = [];
  let opening: number | null = null, closing: number | null = null, last: string | null = null;
  rows.slice(header + 1).forEach((r, k) => {
    const row = header + 2 + k;
    if (!r.some((c) => String(c ?? '').trim())) return;
    const part = at(r, 'part');
    const date = isoDate(at(r, 'date')) ?? last;
    let inP: number | null, outP: number | null;
    if (m.in != null) { inP = paise(at(r, 'in')); outP = paise(at(r, 'out')); }
    else {
      const a = paise(at(r, 'amount')), t = at(r, 'type').toLowerCase();
      const isIn = /^(dr|debit|in|receipt|received)/.test(t), isOut = /^(cr|credit|out|payment|paid)/.test(t);
      inP = isIn ? a : null; outP = isOut ? a : null;
    }
    const bal = m.balance != null ? paise(at(r, 'balance')) : null;
    if (OPENING.test(part)) { opening = (inP ?? 0) - (outP ?? 0) || bal; if (date) last = date; return; }
    if (CLOSING.test(part) || (/\btotal\b/i.test(r.join(' ')) && !isoDate(at(r, 'date')))) { if (CLOSING.test(part)) closing = bal ?? outP ?? inP; return; }
    if (date) last = date;
    if (inP) out.push(make(row, date, part, 'in', Math.abs(inP), bal));
    if (outP) out.push(make(row, date, part, 'out', Math.abs(outP), bal));
  });
  return { rows: out, openingPaise: opening, closingPrintedPaise: closing, hasBalance: m.balance != null, missing: null };
}

function twoSided(rows: string[][], header: number, left: { date: number; part: number; amt: number }, right: { date: number; part: number; amt: number }): CashBookRead {
  const ins: CashRow[] = [], outs: CashRow[] = [];
  let opening: number | null = null, closing: number | null = null;
  const take = (r: string[], row: number, s: typeof left, dir: 'in' | 'out', list: CashRow[], last: { d: string | null }) => {
    const part = String(r[s.part] ?? '').trim(), amt = paise(String(r[s.amt] ?? ''));
    const date = isoDate(String(r[s.date] ?? '')) ?? last.d;
    if (!part && !amt) return;
    if (dir === 'in' && OPENING.test(part)) { opening = amt; if (date) last.d = date; return; }
    if (CLOSING.test(part)) { if (dir === 'out') closing = amt; return; }
    if (/\btotal\b/i.test(part) || !amt) return;
    if (date) last.d = date;
    list.push(make(row, date, part, dir, Math.abs(amt), null));
  };
  const li = { d: null as string | null }, ri = { d: null as string | null };
  rows.slice(header + 1).forEach((r, k) => {
    take(r, header + 2 + k, left, 'in', ins, li);
    take(r, header + 2 + k, right, 'out', outs, ri);
  });
  // In date order, receipts before payments on the same day (as the book is balanced day by day).
  const all = [...ins, ...outs].sort((a, b) => (a.date ?? '').localeCompare(b.date ?? '') || (a.direction === b.direction ? a.row - b.row : a.direction === 'in' ? -1 : 1));
  return { rows: all, openingPaise: opening, closingPrintedPaise: closing, hasBalance: false, missing: null };
}

export interface CashBookCheck { closingPaise: number | null; problem: string | null }

const rs = (p: number) => `₹${(p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`;

/**
 * Runs the cash from the opening: the printed balance column must agree row by row, and cash never goes below zero
 * (a receipt is missing or a figure is wrong). The opening comes from the book, else the cash account's own.
 */
export function cashBookChecks(read: CashBookRead, openingFallback: number | null): CashBookCheck {
  for (const r of read.rows) if (!r.date) return { closingPaise: null, problem: `row ${r.row} (${r.particulars || 'no particulars'}): the date cannot be read` };
  const opening = read.openingPaise ?? openingFallback;
  let bal = opening ?? 0;
  for (const r of read.rows) {
    bal += r.direction === 'in' ? r.amountPaise : -r.amountPaise;
    if (opening != null && read.hasBalance && r.balancePaise != null && r.balancePaise !== bal) {
      return { closingPaise: null, problem: `row ${r.row} (${r.date}, ${r.particulars}): the book's balance is ${rs(r.balancePaise)} but the cash works out to ${rs(bal)} — a figure on or above this row is wrong` };
    }
    if (opening != null && bal < 0) {
      return { closingPaise: null, problem: `cash goes below zero on ${r.date} (row ${r.row}, ${r.particulars}): ${rs(bal)} — a receipt is missing or a figure is wrong` };
    }
  }
  if (opening != null && read.closingPrintedPaise != null && read.closingPrintedPaise !== bal) {
    return { closingPaise: bal, problem: `the book's closing cash is ${rs(read.closingPrintedPaise)} but its entries work out to ${rs(bal)}` };
  }
  return { closingPaise: opening != null ? bal : null, problem: null };
}
