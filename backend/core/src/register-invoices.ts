/**
 * A sales or purchase register (Excel / CSV: one invoice per row) → the same InvoiceRaw rows the invoice reader gives,
 * so a register goes through the very same checks, duplicate detection and Review as invoices read from PDFs.
 * The client is put on its own side (seller in a sales register, buyer in a purchase register). Pure.
 */
import type { InvoiceRaw } from './invoice-rows';
import { parseInrToPaise } from './money';

const n = (h: string) => h.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export type Col = 'no' | 'date' | 'party' | 'gstin' | 'taxable' | 'untaxed' | 'cgst' | 'sgst' | 'igst' | 'cess' | 'round' | 'charges' | 'currency' | 'total' | 'hsn' | 'note' | 'pay';
const COLS: [Col, RegExp][] = [
  ['gstin', /gstin|gst no|gst number|\bgst in\b/],
  ['no', /^(invoice|inv|bill|voucher|doc(ument)?|vch)( no| number| num| #)?$|^(invoice|bill|inv) ?(no|number)|^no$|^ref( no)?$/],
  ['date', /date|\bdt\b|dated/],
  // Sales with no GST in them, in a column of their own.
  ['untaxed', /^(total )?(exports?|exempt(ed)?|nil rated|zero rated|non ?gst|sez)( (sales?|value|amount|amt|supply|supplies|turnover))?( (in )?(inr|rs))?$/],
  ['currency', /\bcurrency\b|\bforeign\b|\bforex\b|^fc\b|exchange rate|^(ex )?rate$/],
  ['taxable', /taxable|assessable|value before tax|net amount|basic( amount| value)?$/],
  ['cgst', /\bcgst\b|central tax/],
  ['sgst', /\bsgst\b|\butgst\b|state tax/],
  ['igst', /\bigst\b|integrated tax/],
  ['cess', /\bcess\b/],
  ['round', /round|^r ?o$/],
  ['charges', /\bcharges\b|freight|insurance|packing/],
  ['total', /^(amount|amt|value|total)( amount| value)? (in )?(inr|rs|rupees)$|^(inr|rs) (amount|amt|value|total)$|^(invoice |bill |gross |grand )?(total|amount|value)( amount| value)?$|(invoice|inv|bill) (value|amt|amount)|total amount|grand total|net payable/],
  ['hsn', /\bhsn\b|\bsac\b/],
  ['note', /credit note|debit note|^type$|voucher type|^nature$/],
  ['pay', /mode|payment|paid by|cash ?\/ ?credit/],
  ['party', /party|customer|client|buyer|supplier|vendor|seller|name|particulars|ledger/],
];
/** Of two columns of one kind, the one that says it outright: "Customer" before "Name", "Invoice date" before "Due date". */
const PLAIN: Partial<Record<Col, RegExp>> = { party: /party|customer|client|buyer|supplier|vendor|seller/, date: /^(invoice|inv|bill|voucher|doc(ument)?)? ?(date|dt)$/ };
/** A name, but of a thing or of the client's own people, not of who was billed. */
const NOT_PARTY = /\b(project|product|item|goods|service|bank|branch|state|city|file|sheet|sales ?(man|person)|agent|employee|staff|user)\b/;

/** What each heading of a register means: heading index → its kind. A kind has one column, but untaxed and currency can have more. */
export function registerColumns(headings: readonly (string | null | undefined)[]): Map<number, Col> {
  const out = new Map<number, Col>(), at = new Map<Col, number>();
  headings.forEach((cell, c) => {
    const h = n(String(cell ?? ''));
    if (!h) return;
    // A heading whose kind is already taken may still be of a later kind.
    for (const [k, re] of COLS) {
      if (!re.test(h) || (k === 'party' && NOT_PARTY.test(h) && !PLAIN.party!.test(h))) continue;
      const had = at.get(k);
      if (had == null || k === 'untaxed' || k === 'currency') { out.set(c, k); at.set(k, c); return; }
      if (PLAIN[k]?.test(h) && !PLAIN[k]!.test(n(String(headings[had] ?? '')))) { out.delete(had); out.set(c, k); at.set(k, c); return; }
    }
  });
  return out;
}

/** An Excel figure worked out by a formula ("47217.88792"): rounded to the paisa. */
const figure = (v: string) => (/^-?[\d,]*\.\d{3,}$/.test(v) ? Number(v.replace(/,/g, '')).toFixed(2) : v);
/** A cell that says only that the bill was cancelled. */
export const CANCELLED = /^\W*((invoice|bill|inv) )?(is |was )?(cancell?ed|void(ed)?)( (invoice|bill|inv))?\W*$/i;

/** "Note", "Credit Note", "CN", "Purchase return" in the type column. Plain "Credit" is a credit sale, not a note. */
const NOTE = /\bnotes?\b|\b[cd] ?\/? ?n\b|\breturns?\b/i;
const DEBIT = /\bdebit\b|\bd ?\/? ?n\b/i;
const paise = (v: string) => (v.trim() ? parseInrToPaise(figure(v.trim())) : null);

export interface RegisterRead {
  invoices: InvoiceRaw[]; headerRow: number | null; missing: string[];
  /** numbers of the invoices the register marks as cancelled: not entered */
  cancelled: string[];
  /** headings not understood that hold a figure on a row whose amount was not found */
  unread: string[];
}

export function registerInvoices(rows: string[][], side: 'sales' | 'purchase', client: { name: string; gstin?: string | null }): RegisterRead {
  let headerRow: number | null = null;
  let map: Partial<Record<Col, number>> = {};
  let cols = new Map<number, Col>();
  for (let i = 0; i < Math.min(rows.length, 25) && headerRow == null; i++) {
    const kinds = registerColumns(rows[i]!);
    const m: Partial<Record<Col, number>> = {};
    for (const [c, k] of kinds) m[k] ??= c;
    if (m.date != null && (m.total != null || m.taxable != null || m.untaxed != null) && (m.party != null || m.no != null)) { headerRow = i; map = m; cols = kinds; }
  }
  if (headerRow == null) return { invoices: [], headerRow: null, missing: ['a heading row with Date, Invoice no / Party and Total / Taxable value'], cancelled: [], unread: [] };
  const all = (r: string[], k: Col) => [...cols].filter(([, x]) => x === k).map(([c]) => String(r[c] ?? '').trim()).filter(Boolean);
  const cancelled: string[] = [];
  const unread = new Set<string>();
  const at = (r: string[], k: Col) => (map[k] == null ? '' : String(r[map[k]!] ?? '').trim());
  /** The total a row with none adds up to; null when that would be a guess. */
  const rowTotal = (r: string[]): { total: string; taxable: string } | null => {
    const value = paise(at(r, 'taxable')), untaxed = all(r, 'untaxed').map(paise).filter((v): v is number => !!v);
    // A taxable value and an export value on one row, with no total: which of them is the bill is not known.
    if (value ? untaxed.length > 0 : !untaxed.length) return null;
    const base = value || untaxed.reduce((a, b) => a + b, 0);
    const tax = (['cgst', 'sgst', 'igst', 'cess'] as const).reduce((a, k) => a + (paise(at(r, k)) ?? 0), 0);
    if (Math.abs(tax) > Math.abs(base) * 0.6) return null; // no such GST: a stray figure
    // Charges that may or may not be on the bill are asked about, unless the figure is only the exchange rate.
    const extra = paise(at(r, 'charges')) ?? 0;
    const rate = all(r, 'currency').some((c) => { const f = paise(c); return !!f && Math.abs((f * extra) / 100 - base) <= Math.abs(base) * 0.01; });
    if (extra && !rate) return null;
    return { total: ((base + tax + (paise(at(r, 'round')) ?? 0)) / 100).toFixed(2), taxable: value ? figure(at(r, 'taxable')) : tax ? (base / 100).toFixed(2) : '' };
  };
  const invoices: InvoiceRaw[] = [];
  const kept: string[][] = [];
  for (const r of rows.slice(headerRow + 1)) {
    if (r.filter((c) => String(c ?? '').trim()).length < 2) continue; // empty, or a year / month heading between the rows
    if (/\b(grand )?total\b/i.test(r.slice(0, 3).join(' ')) && !/\d/.test(at(r, 'date'))) continue; // the register's own total line
    if (!at(r, 'date') && !at(r, 'no')) continue;
    if (r.some((c) => CANCELLED.test(String(c ?? '')))) { cancelled.push(at(r, 'no') || at(r, 'date')); continue; }
    const party = at(r, 'party'), gstinCell = at(r, 'gstin').toUpperCase().replace(/\s/g, '');
    // "Unregistered", "URP", "NA", "-": no GSTIN, not a wrong one.
    const gstin = /^\d/.test(gstinCell) ? gstinCell : '';
    const type = at(r, 'note');
    let taxable = figure(at(r, 'taxable'));
    let total = figure(at(r, 'total'));
    if (/^\W*$/.test(total)) {
      // No total on the row (or no such column): its own value and taxes add up to it.
      const got = rowTotal(r);
      if (got) { total = got.total; taxable = got.taxable; }
      else {
        total = '';
        r.forEach((c, i) => { if (!cols.has(i) && (paise(String(c ?? '')) ?? 0) > 0) { const h = String(rows[headerRow!]![i] ?? '').trim(); if (h) unread.add(h); } });
      }
    }
    const minus = (paise(total) ?? paise(taxable) ?? 0) < 0;
    // A note by its type or its minus amount; a debit note to a customer with a plus amount is an extra charge (a sale).
    const me = { name: client.name, gstin: (client.gstin ?? '').toUpperCase() };
    const them = { name: party, gstin };
    const seller = side === 'sales' ? me : them, buyer = side === 'sales' ? them : me;
    kept.push(r);
    invoices.push({
      seller_name: seller.name, seller_gstin: seller.gstin, buyer_name: buyer.name, buyer_gstin: buyer.gstin,
      invoice_no: at(r, 'no'), invoice_date: at(r, 'date'), hsn: at(r, 'hsn'), description: '',
      taxable_value: taxable, cgst: figure(at(r, 'cgst')), sgst: figure(at(r, 'sgst')), igst: figure(at(r, 'igst')), cess: figure(at(r, 'cess')),
      round_off: figure(at(r, 'round')), total,
      is_credit_or_debit_note: minus || (NOTE.test(type) && !(side === 'sales' && DEBIT.test(type))),
      payment_printed: at(r, 'pay'),
    });
  }
  // Only when the column really tells the two apart (at least one bill is marked as capital goods).
  const CAPITAL = /\bcapital (goods?|assets?)\b|\bfixed assets?\b/i;
  const types = kept.map((r) => at(r, 'note'));
  if (side === 'purchase' && types.some((t) => CAPITAL.test(t))) invoices.forEach((inv, i) => { if (types[i]) inv.capital_goods = CAPITAL.test(types[i]!); });
  return { invoices, headerRow: headerRow + 1, missing: [], cancelled, unread: [...unread] };
}

const OTHER_SIDE = { sales: /\b(purchases?|supplier|vendor|seller|inward)\b/, purchase: /\b(sales?|customer|buyer|billed to|outward)\b/ };

/** Why a sheet full of figures could not be read as a register; null for a cover page, a note or an empty sheet. */
function whyNotRead(rows: string[][]): string | null {
  const full = rows.filter((r) => r.filter((c) => String(c ?? '').trim()).length >= 3 && r.some((c) => (paise(String(c ?? '')) ?? 0) > 0));
  if (full.length < 3) return null;
  const best = rows.slice(0, 25).map((r) => new Set(registerColumns(r).values())).sort((a, b) => b.size - a.size)[0]!;
  if (best.size < 2) return 'no heading row';
  const lacks = [!best.has('date') && 'Date', !best.has('no') && 'Invoice no', !(best.has('total') || best.has('taxable') || best.has('untaxed')) && 'Total'].filter(Boolean);
  return lacks.length ? `no ${lacks.join(' or ')} column` : 'its headings are on different rows';
}

/**
 * A register workbook: its first readable sheet, plus the other sheets with the very same headings (Oct, Nov, Dec…).
 * A sheet of the other side (Sales beside Purchases) or of another layout (payments, summary) is never mixed in: its
 * name comes back in `skipped` when it holds invoice rows. Missing headings are reported as registerInvoices does.
 */
export function registerSheets(sheets: { name: string; rows: string[][] }[], side: 'sales' | 'purchase', client: { name: string; gstin?: string | null }): RegisterRead & { skipped: string[] } {
  const unreadable = sheets.flatMap((s) => { const why = registerInvoices(s.rows, side, client).headerRow == null ? whyNotRead(s.rows) : null; return why ? [`${s.name} (${why})`] : []; });
  const read = sheets.map((s) => {
    const r = registerInvoices(s.rows, side, client);
    const head = r.headerRow == null ? [] : s.rows[r.headerRow - 1]!.map((c) => n(String(c ?? ''))).filter(Boolean);
    return { name: s.name, r, heads: head.join('|'), other: OTHER_SIDE[side].test(`${n(s.name)} ${head.join(' ')}`) && !OTHER_SIDE[side === 'sales' ? 'purchase' : 'sales'].test(`${n(s.name)} ${head.join(' ')}`) };
  }).filter((x) => x.r.invoices.length);
  const first = read.find((x) => !x.other) ?? (read.length === 1 ? read[0] : undefined);
  if (!first) return { ...registerInvoices([], side, client), skipped: [...read.map((x) => x.name), ...unreadable] };
  const take = read.filter((x) => x === first || (!x.other && x.heads === first.heads));
  return { invoices: take.flatMap((x) => x.r.invoices), headerRow: first.r.headerRow, missing: [], cancelled: take.flatMap((x) => x.r.cancelled), unread: [...new Set(take.flatMap((x) => x.r.unread))],
    skipped: [...read.filter((x) => !take.includes(x)).map((x) => x.name), ...unreadable] };
}
