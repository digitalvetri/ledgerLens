/**
 * Invoices printed by Tally (the sales / purchase vouchers of a client's own books, or a supplier's invoice): a PDF with
 * its own text, one invoice or hundreds. Read exactly as printed, without AI: the labels Tally prints ("Invoice No.",
 * "Dated", "Buyer (Bill to)", "Supplier (Bill from)", the totals block) say where each value is. An invoice is returned
 * only when its own figures add up to its printed total; a page that does not read that way is named, never guessed.
 */
import { parseInrToPaise } from './money';
import type { InvoiceRaw } from './invoice-rows';
import type { TextCell } from './statement-pdf';

export interface TallyRead {
  invoices: InvoiceRaw[];
  /** pages (from 1) that are not such an invoice, or whose figures do not add up */
  unread: number[];
}

const GSTIN = /\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/;
const DATE = /\d{1,2}[-/. ][A-Za-z]{3}[a-z]*[-/. ]\d{2,4}|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}/;
const AMOUNT = /^\(?-?\)?\s*[\d,]+\.\d{2}$/;
const text = (cells: TextCell[]) => cells.map((c) => c.s).join(' ').replace(/\s+/g, ' ').trim();
/** "ī11,925.00", "₹ 90,640.00", "(-)0.08" → signed paise; null when it is no amount. */
const amountOf = (s: string): number | null => {
  const t = s.replace(/^[^\d(-]+/, '').trim();
  if (!AMOUNT.test(t)) return null;
  const v = parseInrToPaise(t.replace(/[()\-\s]/g, ''));
  return v == null ? null : /^\(?-/.test(t) ? -v : v;
};
const money = (p: number) => `${p < 0 ? '-' : ''}${(Math.abs(p) / 100).toFixed(2)}`;

/** The value printed under a label ("Invoice No." → the cell below it in the same column). */
function under(rows: TextCell[][], label: RegExp, within: number): string {
  for (let i = 0; i < Math.min(rows.length, within); i++) {
    const cell = rows[i]!.find((c) => label.test(c.s));
    if (!cell) continue;
    const next = [...rows[i]!].filter((c) => c.x0 > cell.x0 + 1).sort((a, b) => a.x0 - b.x0)[0]?.x0 ?? Infinity;
    for (const row of rows.slice(i + 1, i + 3)) {
      const v = row.filter((c) => c.x0 >= cell.x0 - 4 && c.x0 < next - 4).map((c) => c.s).join(' ').trim();
      if (v) return v;
    }
    return '';
  }
  return '';
}

interface Page { rows: TextCell[][]; title: string; no: string; key: string }

function pageOf(rows: TextCell[][]): Page | null {
  const top = rows.slice(0, 4).map(text);
  const title = top.find((t) => /\b(invoice|credit note|debit note|bill of supply)\b/i.test(t) && !/invoice no/i.test(t)) ?? '';
  if (!title || !rows.some((r) => r.some((c) => /^(Buyer|Supplier|Party|Consignee)\b.*\(?(Bill (to|from)|Ship to)/i.test(c.s)))) return null;
  const no = under(rows, /^(Invoice|Credit Note|Debit Note|Voucher|Bill) No\.?/i, 12);
  return no ? { rows, title, no, key: `${title.replace(/\(?page.*$/i, '').trim()}|${no}` } : null;
}

const RATES = [0.1, 0.25, 1, 1.5, 3, 5, 6, 7.5, 12, 18, 28, 40];

function invoiceOf(pages: Page[]): InvoiceRaw | null {
  const rows = pages[0]!.rows;
  // The books' own company is printed at the top left; the other side under "Buyer" / "Supplier".
  const partyAt = rows.findIndex((r) => r.some((c) => /^(Buyer|Supplier|Party)\b.*\(Bill (to|from)\)/i.test(c.s)));
  if (partyAt < 0) return null;
  const supplier = /Supplier|Bill from/i.test(text(rows[partyAt]!));
  const titleAt = rows.findIndex((r) => text(r) === pages[0]!.title);
  const left = Math.min(...rows.map((r) => r[0]?.x0 ?? Infinity));
  const company = rows.slice(titleAt + 1, partyAt).find((r) => r.length && r[0]!.x0 <= left + 4)?.[0]?.s ?? '';
  const party = rows[partyAt + 1]?.[0]?.s ?? '';
  const headAt = rows.findIndex((r, i) => i > partyAt && /description of goods|particulars|description of services/i.test(text(r)) && /amount/i.test(text(r)));
  if (!company || !party || headAt < 0) return null;
  const shipAt = rows.findIndex((r) => r.some((c) => /^Consignee/i.test(c.s)));
  const gstinIn = (a: number, b: number) => GSTIN.exec(rows.slice(a, b).map(text).filter((t) => /GSTIN/i.test(t)).join(' '))?.[0] ?? '';
  const stateIn = (a: number, b: number) => /State Name\s*:?\s*(.+?),?\s*Code\s*:?\s*(\d{2})/i.exec(rows.slice(a, b).map(text).join(' '));
  const companyEnd = shipAt > 0 && shipAt < partyAt ? shipAt : partyAt;
  const partyEnd = shipAt > partyAt ? shipAt : headAt;

  const items: { item: string; amount: number; code?: string }[] = [], charges: { item: string; amount: number; code?: string }[] = [];
  const tax = { cgst: 0, sgst: 0, igst: 0, cess: 0 };
  let round = 0, total: number | null = null, subtotal = false;
  const hsn = new Set<string>();
  for (const p of pages) {
    const from = p.rows.findIndex((r) => /description of goods|particulars|description of services/i.test(text(r)) && /amount/i.test(text(r)));
    if (from < 0) return null;
    let totalNext = false; // "Total" / "Total 412 PCS" with its amount printed on the next line
    for (const r of p.rows.slice(from + 1)) {
      const line = text(r);
      if (/^amount chargeable|^amount \(in words|^continued|^e\. ?& ?o\.? ?e/i.test(line)) break;
      const last = amountOf(r.at(-1)!.s);
      if (last == null) { if (/^total\b/i.test(line)) totalNext = true; continue; }
      if (totalNext && r.length === 1) { total = last; break; }
      const label = text(r.slice(0, -1)).replace(/^less\s*:?\s*/i, '');
      if (/^total\b/i.test(label) || (!label && /^total/i.test(line))) { total = last; break; }
      if (!label) { subtotal = true; continue; }
      const t = label.toLowerCase();
      const kind = /round/.test(t) ? 'round' : /\bcgst\b|central tax/.test(t) ? 'cgst' : /\b(sgst|utgst)\b|state tax/.test(t) ? 'sgst' : /\bigst\b|integrated tax/.test(t) ? 'igst' : /\bcess\b/.test(t) ? 'cess' : null;
      if (kind === 'round') round += last;
      else if (kind) tax[kind] += last;
      else {
        const codes = r.slice(1, -1).map((c) => c.s.match(/^\d{4,8}$/)?.[0]).filter((x): x is string => !!x);
        for (const c of codes) hsn.add(c);
        const isItem = !subtotal && !Object.values(tax).some(Boolean) && (codes.length > 0 || /\b\d[\d,.]*\s*[A-Za-z.]+\b.*\b\d[\d,]*\.\d{2}\b/.test(text(r.slice(1, -1))) || /^\d{1,3}$/.test(r[0]!.s));
        (isItem ? items : charges).push({ item: label.replace(/^\d{1,3}\s+/, '').replace(/\s\d{4,8}(?=\s|$).*$/, '').replace(/\s\d[\d,.]*\s+[A-Z]{2,4}\b.*$/, '').replace(/\s+[\d.]+\s*%$/, '').trim(), amount: last, code: codes[0] });
      }
    }
  }
  if (total == null || total <= 0 || !items.length) return null;
  const goods = items.reduce((n, i) => n + i.amount, 0), extra = charges.reduce((n, i) => n + i.amount, 0);
  const taxes = tax.cgst + tax.sgst + tax.igst + tax.cess;
  if (goods + extra + taxes + round !== total) return null;
  // Insurance, freight or a discount printed before the GST is part of the value taxed when the GST was worked out on it.
  const fits = (base: number) => { const gst = tax.cgst + tax.sgst + tax.igst; return base > 0 && RATES.some((r) => Math.abs(Math.round((base * r) / 100) - gst) <= Math.max(5, items.length + charges.length)); };
  const inValue = !extra || fits(goods + extra) || !fits(goods);
  const taxable = inValue ? goods + extra : goods;

  const note = /credit note|debit note/i.test(pages[0]!.title);
  const supplierNo = supplier ? under(rows, /^Supplier(?:'|’)?s? Invoice No/i, 14) : '';
  const ownDate = DATE.exec(under(rows, /^Dated$/i, 12))?.[0] ?? '';
  const theirNo = supplierNo.replace(/\s*\bdt\.?\s.*$/i, '').trim();
  const other = { name: party, gstin: gstinIn(partyAt, partyEnd) }, self = { name: company, gstin: gstinIn(titleAt + 1, companyEnd) };
  const [seller, buyer] = supplier ? [other, self] : [self, other];
  const pos = supplier ? stateIn(titleAt + 1, companyEnd) : stateIn(partyAt, partyEnd);
  const lines = [...items, ...(inValue ? charges : [])];
  return {
    seller_name: seller.name, seller_gstin: seller.gstin, buyer_name: buyer.name, buyer_gstin: buyer.gstin,
    invoice_no: theirNo || pages[0]!.no, invoice_date: ownDate,
    hsn: [...hsn].join(', '), ...(hsnOf(items, taxable) ?? {}), description: items.slice(0, 2).map((i) => i.item).join(', ').slice(0, 80) + (items.length > 2 ? ` + ${items.length - 2} more` : ''),
    taxable_value: money(taxable), cgst: tax.cgst ? money(tax.cgst) : '', sgst: tax.sgst ? money(tax.sgst) : '', igst: tax.igst ? money(tax.igst) : '', cess: tax.cess ? money(tax.cess) : '',
    round_off: round ? money(round) : '', total: money(total), total_printed: true,
    is_credit_or_debit_note: note, handwritten: false, payment_printed: '', unreadable: [],
    lines: lines.every((l) => l.amount > 0) ? lines.map((l) => ({ item: l.item, amount: money(l.amount) })) : [],
    place_of_supply: pos ? `${pos[2]}-${pos[1]!.trim()}` : '', reverse_charge: false, discount: '', other_charges: inValue ? '' : money(extra),
    tax_inclusive: false, original_invoice_no: note ? under(rows, /^Original Invoice No/i, 14).replace(/\s*\bdt\.?\s.*$/i, '').trim() : '', note_reason: '',
  };
}

/** Value taxed per HSN / SAC code when every line prints one; a charge taxed with the goods goes with the largest. */
function hsnOf(items: { amount: number; code?: string }[], taxable: number): { hsn_values: { hsn: string; taxable: string }[] } | null {
  if (!items.every((i) => i.code)) return null;
  const by = new Map<string, number>();
  for (const i of items) by.set(i.code!, (by.get(i.code!) ?? 0) + i.amount);
  const rows = [...by].sort((a, b) => b[1] - a[1]);
  rows[0]![1] += taxable - rows.reduce((n, r) => n + r[1], 0);
  return rows.every((r) => r[1] > 0) ? { hsn_values: rows.map(([hsn, n]) => ({ hsn, taxable: money(n) })) } : null;
}

/** The Tally invoices on a PDF's pages; null when it is not such a file (no page of it reads that way). */
export function readTallyInvoices(pages: TextCell[][][]): TallyRead | null {
  const groups: { pages: Page[]; nos: number[] }[] = [];
  const unread: number[] = [];
  pages.forEach((rows, i) => {
    if (!rows.length) return; // a blank page
    const p = pageOf(rows);
    if (!p) { unread.push(i + 1); return; }
    const last = groups.at(-1);
    if (last && last.pages[0]!.key === p.key && last.nos.at(-1) === i) { last.pages.push(p); last.nos.push(i + 1); }
    else groups.push({ pages: [p], nos: [i + 1] });
  });
  if (!groups.length) return null;
  const invoices: InvoiceRaw[] = [];
  for (const g of groups) {
    const inv = invoiceOf(g.pages);
    if (inv) invoices.push(inv);
    else unread.push(...g.nos);
  }
  return invoices.length ? { invoices, unread: unread.sort((a, b) => a - b) } : null;
}
