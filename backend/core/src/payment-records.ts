/**
 * Payment records and advance registers (Excel / CSV): customer receipts, supplier payments, payment registers,
 * customer / supplier advance lists. Each row is one payment: date, party, amount, how it was paid, its reference
 * (UTR / cheque / transaction id) and, when given, the invoice it pays. Pure: nothing is posted here.
 *
 * Nothing is guessed: a row whose side (received / paid, customer / supplier) cannot be told from the file is marked
 * with what is missing, and the list's own total line is skipped.
 */
import { invoiceDate } from './invoice-rows';
import { parseInrToPaise } from './money';

export type PaymentSide = 'customer' | 'supplier';
export type PaymentMode = 'cash' | 'upi' | 'cheque' | 'bank' | 'card' | 'unknown';

export interface PaymentRecord {
  row: number;
  /** YYYY-MM-DD, or null when not readable */
  date: string | null;
  party: string;
  amountPaise: number | null;
  /** customer = money received from a customer; supplier = money paid to a supplier */
  side: PaymentSide | null;
  advance: boolean;
  mode: PaymentMode;
  ref: string | null;
  /** the invoice / bill it pays, when the file names one */
  against: string | null;
  note: string;
  /** what stops this row from being entered (missing date, amount, party or side) */
  missing: string[];
}

export interface PaymentRead { records: PaymentRecord[]; headerRow: number | null; missing: string | null }

type Col = 'date' | 'party' | 'amount' | 'received' | 'paid' | 'mode' | 'ref' | 'against' | 'type' | 'note';
const COLS: [Col, RegExp][] = [
  ['against', /against|invoice|bill( no| ref| number)?$|^inv|bill ref|^towards$/],
  ['ref', /utr|cheque|chq|ref(erence)?( no)?$|txn id|transaction id|transaction no|instrument no|rrn/],
  ['date', /date|^dt\.?$|\bdt$/],
  ['mode', /mode|method|instrument|paid via|paid by|via/],
  ['received', /^(amount )?received( amount| rs| inr)?$|^receipt( amount)?$|^credit$|^cr$|money in/],
  ['paid', /^(amount )?paid( amount| rs| inr)?$|^payment( amount)?$|^debit$|^dr$|money out/],
  ['amount', /amount|^amt\.?$|^value$|^total$|^rs\.?$|^inr$|^advance( paid| received| given| taken)?$/],
  ['type', /^type$|nature|rec(eive)?d ?\/ ?paid|paid ?\/ ?rec(eive)?d|in ?\/ ?out|dr ?\/ ?cr|^category$/],
  ['note', /narration|remark|note|description|purpose/],
  ['party', /party|customer|client|supplier|vendor|creditor|debtor|name|paid to|received from|payee|payer|particulars|ledger/],
];

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9/ ]+/g, ' ').replace(/\s+/g, ' ').trim();

export function modeOf(text: string, ref: string | null): PaymentMode {
  const t = text.toLowerCase();
  if (/\bcash\b/.test(t)) return 'cash';
  if (/upi|gpay|google pay|phonepe|paytm|bhim/.test(t)) return 'upi';
  if (/cheque|chq|\bdd\b|demand draft/.test(t)) return 'cheque';
  if (/card/.test(t)) return 'card';
  if (/neft|rtgs|imps|bank|transfer|online/.test(t)) return 'bank';
  if (ref && /^\d{12}$/.test(ref)) return 'upi';
  return 'unknown';
}

function isoDate(v: string): string | null {
  const t = v.trim();
  if (/^\d{5}$/.test(t)) {
    // Excel serial day number
    const d = new Date(Date.UTC(1899, 11, 30) + Number(t) * 86_400_000);
    return d.toISOString().slice(0, 10);
  }
  const dmy = invoiceDate(t.replace(/T.*$/, ''));
  if (!dmy) return null;
  const [d, m, y] = dmy.split('/');
  return `${y}-${m}-${d}`;
}

/**
 * kind: what the document was sorted as. A customer receipts list is all 'customer', a supplier payments list all
 * 'supplier'; an advances register (or a mixed payment register) needs each row's side from a Type / Received-Paid
 * column, or from separate Received and Paid columns.
 */
/** kind 'mixed': a payment register of both sides — each row's side from its Received / Paid column. */
export function readPaymentRecords(rows: string[][], kind: 'customer_payments' | 'supplier_payments' | 'advances' | 'mixed'): PaymentRead {
  let headerRow: number | null = null;
  let map: Partial<Record<Col, number>> = {};
  for (let i = 0; i < Math.min(rows.length, 25) && headerRow == null; i++) {
    const m: Partial<Record<Col, number>> = {};
    (rows[i] ?? []).forEach((cell, c) => {
      const h = norm(String(cell ?? ''));
      if (!h) return;
      const hit = COLS.find(([k, re]) => m[k] == null && re.test(h));
      if (hit) m[hit[0]] = c;
    });
    if (m.date != null && m.party != null && (m.amount != null || m.received != null || m.paid != null)) { headerRow = i; map = m; }
  }
  if (headerRow == null) return { records: [], headerRow: null, missing: 'a heading row with Date, Party / Name and Amount (or Received / Paid) columns' };

  const at = (r: string[], k: Col) => (map[k] == null ? '' : String(r[map[k]!] ?? '').trim());
  const paise = (v: string) => (v ? parseInrToPaise(v.replace(/\b(dr|cr)\b/gi, '')) : null);
  const records: PaymentRecord[] = [];
  rows.slice(headerRow + 1).forEach((r, k) => {
    const row = headerRow! + 2 + k;
    if (!r.some((c) => String(c ?? '').trim())) return;
    if (/\b(grand )?total\b/i.test(r.join(' ')) && !isoDate(at(r, 'date'))) return; // the list's own total line
    const party = at(r, 'party').replace(/\s+/g, ' ');
    const typeText = `${at(r, 'type')} ${at(r, 'note')}`.toLowerCase();
    const received = paise(at(r, 'received')), paid = paise(at(r, 'paid'));
    let amountPaise = paise(at(r, 'amount'));
    // The row's own Received / Paid column or Type says its side; the list's kind is only the fallback (a "receipts"
    // list can still carry payments made).
    let side: PaymentSide | null = null;
    if (received && !paid) { amountPaise = amountPaise ?? received; side = 'customer'; }
    else if (paid && !received) { amountPaise = amountPaise ?? paid; side = 'supplier'; }
    if (!side) {
      if (/\b(received|recd|receipt|from customer|customer|cr)\b/.test(typeText)) side = 'customer';
      else if (/\b(paid|payment|to supplier|supplier|vendor|dr)\b/.test(typeText)) side = 'supplier';
    }
    side ??= kind === 'customer_payments' ? 'customer' : kind === 'supplier_payments' ? 'supplier' : null;
    if (amountPaise != null) amountPaise = Math.abs(amountPaise);
    const ref = at(r, 'ref').replace(/\s+/g, '') || null;
    const against = at(r, 'against') || null;
    const date = isoDate(at(r, 'date'));
    const missing: string[] = [];
    if (!date) missing.push('date');
    if (!party) missing.push('party name');
    if (!amountPaise) missing.push('amount');
    if (!side) missing.push('whether it was received from a customer or paid to a supplier');
    records.push({
      row, date, party, amountPaise: amountPaise || null, side,
      advance: kind === 'advances' || /advance/.test(typeText) || /^advance\b/i.test(against ?? ''),
      mode: modeOf(`${at(r, 'mode')} ${at(r, 'note')}`, ref), ref, against: /^advance\b/i.test(against ?? '') ? null : against,
      note: at(r, 'note'), missing,
    });
  });
  return { records, headerRow, missing: null };
}
