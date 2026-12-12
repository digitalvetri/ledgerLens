/**
 * A sales or purchase register (Excel / CSV: one invoice per row) → the same InvoiceRaw rows the invoice reader gives,
 * so a register goes through the very same checks, duplicate detection and Review as invoices read from PDFs.
 * The client is put on its own side (seller in a sales register, buyer in a purchase register). Pure.
 */
import type { InvoiceRaw } from './invoice-rows';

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
    const party = at(r, 'party'), gstin = at(r, 'gstin').toUpperCase();
    const me = { name: client.name, gstin: (client.gstin ?? '').toUpperCase() };
    const them = { name: party, gstin };
    const seller = side === 'sales' ? me : them, buyer = side === 'sales' ? them : me;
    kept.push(r);
    invoices.push({
      seller_name: seller.name, seller_gstin: seller.gstin, buyer_name: buyer.name, buyer_gstin: buyer.gstin,
      invoice_no: at(r, 'no'), invoice_date: at(r, 'date'), hsn: at(r, 'hsn'), description: '',
      taxable_value: at(r, 'taxable'), cgst: at(r, 'cgst'), sgst: at(r, 'sgst'), igst: at(r, 'igst'), cess: at(r, 'cess'),
      round_off: at(r, 'round'), total: at(r, 'total') || '',
      is_credit_or_debit_note: /credit|debit|return/i.test(at(r, 'note')),
      payment_printed: at(r, 'pay'),
    });
  }
  // Only when the column really tells the two apart (at least one bill is marked as capital goods).
  const CAPITAL = /\bcapital (goods?|assets?)\b|\bfixed assets?\b/i;
  const types = kept.map((r) => at(r, 'note'));
  if (side === 'purchase' && types.some((t) => CAPITAL.test(t))) invoices.forEach((inv, i) => { if (types[i]) inv.capital_goods = CAPITAL.test(types[i]!); });
  return { invoices, headerRow: headerRow + 1, missing: [] };
}
