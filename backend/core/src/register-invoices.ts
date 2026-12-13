/**
 * A sales or purchase register (Excel / CSV: one invoice per row) → the same InvoiceRaw rows the invoice reader gives,
 * so a register goes through the very same checks, duplicate detection and Review as invoices read from PDFs.
 * The client is put on its own side (seller in a sales register, buyer in a purchase register). Pure.
 */
import type { InvoiceRaw } from './invoice-rows';
import { parseInrToPaise } from './money';

const n = (h: string) => h.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

type Col = 'no' | 'date' | 'party' | 'gstin' | 'taxable' | 'cgst' | 'sgst' | 'igst' | 'cess' | 'round' | 'total' | 'hsn' | 'note' | 'pay';
const COLS: [Col, RegExp][] = [
  ['gstin', /gstin|gst no|gst number|\bgst in\b/],
  ['no', /^(invoice|inv|bill|voucher|doc(ument)?|vch)( no| number| num| #)?$|^(invoice|bill|inv) ?(no|number)|^no$|^ref( no)?$/],
  ['date', /date|\bdt\b|dated/],
  ['taxable', /taxable|assessable|value before tax|net amount|basic( amount| value)?$/],
  ['cgst', /\bcgst\b|central tax/],
  ['sgst', /\bsgst\b|\butgst\b|state tax/],
  ['igst', /\bigst\b|integrated tax/],
  ['cess', /\bcess\b/],
  ['round', /round|^r ?o$/],
  ['total', /^(invoice |bill |gross |grand )?(total|amount|value)( amount| value)?$|(invoice|inv|bill) (value|amt|amount)|total amount|grand total|net payable/],
  ['hsn', /\bhsn\b|\bsac\b/],
  ['note', /credit note|debit note|^type$|voucher type|^nature$/],
  ['pay', /mode|payment|paid by|cash ?\/ ?credit/],
  ['party', /party|customer|buyer|supplier|vendor|seller|name|particulars|ledger/],
];

/** "Note", "Credit Note", "CN", "Purchase return" in the type column. Plain "Credit" is a credit sale, not a note. */
const NOTE = /\bnotes?\b|\b[cd] ?\/? ?n\b|\breturns?\b/i;
const DEBIT = /\bdebit\b|\bd ?\/? ?n\b/i;
const paise = (v: string) => (v.trim() ? parseInrToPaise(v) : null);

export interface RegisterRead { invoices: InvoiceRaw[]; headerRow: number | null; missing: string[] }

export function registerInvoices(rows: string[][], side: 'sales' | 'purchase', client: { name: string; gstin?: string | null }): RegisterRead {
  let headerRow: number | null = null;
  let map: Partial<Record<Col, number>> = {};
  for (let i = 0; i < Math.min(rows.length, 25) && headerRow == null; i++) {
    const m: Partial<Record<Col, number>> = {};
    rows[i]!.forEach((cell, c) => {
      const h = n(String(cell ?? ''));
      if (!h) return;
      const hit = COLS.find(([k, re]) => m[k] == null && re.test(h));
      if (hit) m[hit[0]] = c;
    });
    if (m.date != null && (m.total != null || m.taxable != null) && (m.party != null || m.no != null)) { headerRow = i; map = m; }
  }
  if (headerRow == null) return { invoices: [], headerRow: null, missing: ['a heading row with Date, Invoice no / Party and Total / Taxable value'] };
  const at = (r: string[], k: Col) => (map[k] == null ? '' : String(r[map[k]!] ?? '').trim());
  const invoices: InvoiceRaw[] = [];
  const kept: string[][] = [];
  for (const r of rows.slice(headerRow + 1)) {
    if (!r.some((c) => String(c ?? '').trim())) continue;
    if (/\b(grand )?total\b/i.test(r.slice(0, 3).join(' ')) && !/\d/.test(at(r, 'date'))) continue; // the register's own total line
    if (!at(r, 'date') && !at(r, 'no')) continue;
    const party = at(r, 'party'), gstinCell = at(r, 'gstin').toUpperCase().replace(/\s/g, '');
    // "Unregistered", "URP", "NA", "-": no GSTIN, not a wrong one.
    const gstin = /^\d/.test(gstinCell) ? gstinCell : '';
    const type = at(r, 'note');
    const taxable = at(r, 'taxable');
    // No total column: the row's own taxable value and taxes add up to it.
    const parts = (['taxable', 'cgst', 'sgst', 'igst', 'cess', 'round'] as const).map((k) => paise(at(r, k)) ?? 0);
    const total = at(r, 'total') || (map.total == null && paise(taxable) != null ? (parts.reduce((a, b) => a + b, 0) / 100).toFixed(2) : '');
    const minus = (paise(total) ?? paise(taxable) ?? 0) < 0;
    // A note by its type or its minus amount; a debit note to a customer with a plus amount is an extra charge (a sale).
    const me = { name: client.name, gstin: (client.gstin ?? '').toUpperCase() };
    const them = { name: party, gstin };
    const seller = side === 'sales' ? me : them, buyer = side === 'sales' ? them : me;
    kept.push(r);
    invoices.push({
      seller_name: seller.name, seller_gstin: seller.gstin, buyer_name: buyer.name, buyer_gstin: buyer.gstin,
      invoice_no: at(r, 'no'), invoice_date: at(r, 'date'), hsn: at(r, 'hsn'), description: '',
      taxable_value: taxable, cgst: at(r, 'cgst'), sgst: at(r, 'sgst'), igst: at(r, 'igst'), cess: at(r, 'cess'),
      round_off: at(r, 'round'), total,
      is_credit_or_debit_note: minus || (NOTE.test(type) && !(side === 'sales' && DEBIT.test(type))),
      payment_printed: at(r, 'pay'),
    });
  }
  // Only when the column really tells the two apart (at least one bill is marked as capital goods).
  const CAPITAL = /\bcapital (goods?|assets?)\b|\bfixed assets?\b/i;
  const types = kept.map((r) => at(r, 'note'));
  if (side === 'purchase' && types.some((t) => CAPITAL.test(t))) invoices.forEach((inv, i) => { if (types[i]) inv.capital_goods = CAPITAL.test(types[i]!); });
  return { invoices, headerRow: headerRow + 1, missing: [] };
}

const OTHER_SIDE = { sales: /\b(purchases?|supplier|vendor|seller|inward)\b/, purchase: /\b(sales?|customer|buyer|billed to|outward)\b/ };

/**
 * A register workbook: its first readable sheet, plus the other sheets with the very same headings (Oct, Nov, Dec…).
 * A sheet of the other side (Sales beside Purchases) or of another layout (payments, summary) is never mixed in: its
 * name comes back in `skipped` when it holds invoice rows. Missing headings are reported as registerInvoices does.
 */
export function registerSheets(sheets: { name: string; rows: string[][] }[], side: 'sales' | 'purchase', client: { name: string; gstin?: string | null }): RegisterRead & { skipped: string[] } {
  const read = sheets.map((s) => {
    const r = registerInvoices(s.rows, side, client);
    const head = r.headerRow == null ? [] : s.rows[r.headerRow - 1]!.map((c) => n(String(c ?? ''))).filter(Boolean);
    return { name: s.name, r, heads: head.join('|'), other: OTHER_SIDE[side].test(`${n(s.name)} ${head.join(' ')}`) && !OTHER_SIDE[side === 'sales' ? 'purchase' : 'sales'].test(`${n(s.name)} ${head.join(' ')}`) };
  }).filter((x) => x.r.invoices.length);
  const first = read.find((x) => !x.other) ?? (read.length === 1 ? read[0] : undefined);
  if (!first) return { ...registerInvoices([], side, client), skipped: read.map((x) => x.name) };
  const take = read.filter((x) => x === first || (!x.other && x.heads === first.heads));
  return { invoices: take.flatMap((x) => x.r.invoices), headerRow: first.r.headerRow, missing: [], skipped: read.filter((x) => !take.includes(x)).map((x) => x.name) };
}
