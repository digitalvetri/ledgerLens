/**
 * Client clarifications: one sheet of answers to what was held (Review, Recheck, Correction, Suspense). Each row
 * names the document it answers (file name or bill / reference number) — or, for a bank entry, its date and amount —
 * and says what to do: approve it as read, correct it with the values given, ignore it, or explain a bank entry.
 * Any column names; nothing is guessed: a row whose action cannot be told is listed back with what is missing. Pure.
 */
import { invoiceDate } from './invoice-rows';
import { parseInrToPaise } from './money';

export type ClarifyAction = 'approve' | 'correct' | 'ignore' | 'explain';

export interface Clarification {
  row: number;
  /** the document's file name, as uploaded */
  file: string | null;
  /** a bill / invoice / reference number on it */
  ref: string | null;
  action: ClarifyAction | null;
  date: string | null;
  party: string | null;
  partyGstin: string | null;
  amountPaise: number | null;
  taxablePaise: number | null;
  cgstPaise: number | null;
  sgstPaise: number | null;
  igstPaise: number | null;
  /** 'igst' / 'cgst_sgst' when the answer says which GST applies */
  gstType: 'igst' | 'cgst_sgst' | null;
  /** ledger / expense head */
  head: string | null;
  interestPaise: number | null;
  principalPaise: number | null;
  /** money in / out, for a bank entry */
  direction: 'in' | 'out' | null;
  note: string;
  missing: string[];
}

type Col = 'file' | 'ref' | 'action' | 'date' | 'party' | 'gstin' | 'amount' | 'taxable' | 'cgst' | 'sgst' | 'igst' | 'gsttype' | 'head' | 'interest' | 'principal' | 'direction' | 'note';
const COLS: [Col, RegExp][] = [
  ['file', /^(file|file ?name|document|document name|doc|attachment|photo)$/],
  ['ref', /^(bill|invoice|voucher|ref|reference|utr|cheque)( ?(no|number|#|ref))?$/],
  ['action', /^(action|what to do|decision|answer|resolution|status|instruction)$/],
  ['gsttype', /^(gst type|tax type|gst applicable|supply type)$/],
  ['gstin', /gstin/],
  ['taxable', /^(taxable|taxable value|taxable amount|base amount|value before tax)$/],
  ['cgst', /^cgst( amount)?$/],
  ['sgst', /^(sgst|utgst)( amount)?$/],
  ['igst', /^igst( amount)?$/],
  ['interest', /^interest( amount| part)?$/],
  ['principal', /^principal( amount| part)?$/],
  ['date', /date|^dt\.?$/],
  ['amount', /^(correct )?(amount|total|bill total|invoice total|correct total|total amount|amt|value|emi)( rs| inr)?$/],
  ['direction', /^(direction|in ?\/ ?out|dr ?\/ ?cr|received ?\/ ?paid|type)$/],
  ['head', /^(head|ledger|expense head|account|account head|category|nature)$/],
  ['party', /party|customer|supplier|vendor|paid to|received from|name|from ?\/ ?to/],
  ['note', /note|remark|reason|explanation|details|problem|issue|comment/],
];

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9/+# ]+/g, ' ').replace(/\s+/g, ' ').trim();

function isoDate(v: string): string | null {
  const t = v.trim();
  if (!t) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(t)) return t.slice(0, 10);
  if (/^\d{5}$/.test(t)) return new Date(Date.UTC(1899, 11, 30) + Number(t) * 86_400_000).toISOString().slice(0, 10);
  const dmy = invoiceDate(t);
  if (!dmy) return null;
  const [d, m, y] = dmy.split('/');
  return `${y}-${m}-${d}`;
}

export function actionOf(text: string): ClarifyAction | null {
  const t = text.toLowerCase();
  if (/\b(ignore|skip|do not post|don'?t post|not ours|not our|reject|cancel|discard|reference only|keep as reference|wrong file|already (posted|entered))\b/.test(t)) return 'ignore';
  if (/\b(correct|corrected|change|replace|fix|use (the )?(amount|total|values?)|actual|re-?enter)\b/.test(t)) return 'correct';
  if (/\b(explain|explained|bank entry|suspense|identify|identified|party is)\b/.test(t)) return 'explain';
  if (/\b(approve|approved|ok|okay|confirm|confirmed|fine|as read|yes|post it|genuine)\b/.test(t)) return 'approve';
  return null;
}

/** Reads the first sheet of rows that has a heading with a File / Reference (or Date + Amount) and an Action / value column. */
export function readClarifications(rows: string[][]): { rows: Clarification[]; headerRow: number | null } {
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
    const names = m.file != null || m.ref != null || (m.date != null && m.amount != null);
    if (names && m.action != null) { headerRow = i; map = m; }
  }
  if (headerRow == null) return { rows: [], headerRow: null };
  const at = (r: string[], k: Col) => (map[k] == null ? '' : String(r[map[k]!] ?? '').trim());
  const paise = (v: string) => {
    if (!v) return null;
    const p = parseInrToPaise(v.replace(/\b(dr|cr|rs\.?|inr)\b/gi, ''));
    return p == null ? null : Math.abs(p);
  };
  const out: Clarification[] = [];
  rows.slice(headerRow + 1).forEach((r, k) => {
    if (!r.some((c) => String(c ?? '').trim())) return;
    const actionText = at(r, 'action');
    const gt = `${at(r, 'gsttype')} ${actionText}`.toLowerCase();
    const dir = `${at(r, 'direction')}`.toLowerCase();
    const c: Clarification = {
      row: headerRow! + 2 + k,
      file: at(r, 'file') || null,
      ref: at(r, 'ref') || null,
      action: actionOf(actionText),
      date: isoDate(at(r, 'date')),
      party: at(r, 'party') || null,
      partyGstin: at(r, 'gstin').toUpperCase() || null,
      amountPaise: paise(at(r, 'amount')),
      taxablePaise: paise(at(r, 'taxable')),
      cgstPaise: paise(at(r, 'cgst')),
      sgstPaise: paise(at(r, 'sgst')),
      igstPaise: paise(at(r, 'igst')),
      gstType: /\bigst\b|inter.?state/.test(gt) ? 'igst' : /cgst|sgst|intra.?state/.test(gt) ? 'cgst_sgst' : null,
      head: at(r, 'head') || null,
      interestPaise: paise(at(r, 'interest')),
      principalPaise: paise(at(r, 'principal')),
      direction: /\b(in|credit|cr|received|receipt)\b/.test(dir) ? 'in' : /\b(out|debit|dr|paid|payment)\b/.test(dir) ? 'out' : null,
      note: at(r, 'note'),
      missing: [],
    };
    if (!c.action) c.missing.push('what to do (approve / correct / ignore / explain)');
    if (!c.file && !c.ref && !(c.date && c.amountPaise)) c.missing.push('which document (file name or bill number) or which bank entry (date + amount)');
    out.push(c);
  });
  return { rows: out, headerRow };
}
