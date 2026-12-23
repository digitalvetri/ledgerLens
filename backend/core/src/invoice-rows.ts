/** Invoice rows for the Book converter's Sales / Purchase tools: pure parsing and checks (safe in the browser). */
import { parseInrToPaise } from './money';

/** Raw invoice as the AI transcribed it (all strings exactly as printed). */
export interface InvoiceRaw {
  seller_name: string; seller_gstin: string; buyer_name: string; buyer_gstin: string; invoice_no: string; invoice_date: string;
  /** the taxed value of each code, when the invoice's lines print them */
  hsn_values?: { hsn: string; taxable: string }[];
  hsn: string; description: string; taxable_value: string; cgst: string; sgst: string; igst: string; cess: string;
  round_off: string; total: string; is_credit_or_debit_note: boolean;
  /** How the bill says it was paid, copied as printed ("CASH", "PAID - CASH", "GPay", "Credit 30 days", a "Cash memo"
   *  title…); "" when nothing is printed. Code decides the mode from it (payModeFromText); older readings lack it. */
  payment_printed?: string;
  /** written by hand (bill-book page, slip, expense note): always checked by a person. Older readings lack it. */
  handwritten?: boolean;
  /** item lines as written, amounts as strings ("Tea", "120"); [] / missing when not read */
  lines?: { item: string; amount: string }[];
  /** fields present on the paper but not legible (blur, cut off): the document needs a clearer copy of just these */
  unreadable?: string[];
  /** Place of supply as printed ("33-Tamil Nadu", "Karnataka"); "" when not printed. Older readings lack it. */
  place_of_supply?: string;
  /** "Reverse charge: Yes" printed (the buyer pays the GST). */
  reverse_charge?: boolean;
  /** a credit / debit note: the original invoice it refers to, as printed */
  original_invoice_no?: string;
  /** a credit / debit note: what it says it is for, word for word */
  note_reason?: string;
  /** Discount and other charges (freight, packing…) printed as separate totals; "" when none. */
  discount?: string;
  other_charges?: string;
  /** item amounts are printed INCLUDING GST (MRP / thermal bills). */
  tax_inclusive?: boolean;
  /** false when no grand total is printed (or it cannot be seen): then `total` was NOT copied and must not be trusted. */
  total_printed?: boolean;
  /** a purchase register whose Type column tells capital goods from the rest: what it says of this bill */
  capital_goods?: boolean;
}

export type InvoiceSide = 'sales' | 'purchase';

/** One row of Sales.xlsx / Purchase.xlsx. Amounts in paise; date as DD/MM/YYYY (the Import page's default). */
export interface InvoiceRow {
  file: string;
  date: string;
  number: string;
  party: string;
  gstin: string;
  hsn: string;
  description: string;
  taxablePaise: number | null;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  cessPaise: number;
  totalPaise: number | null;
  /** The client's own side as printed: seller GSTIN/name on a sale, buyer on a purchase. Used to spot a bill uploaded
   *  on the wrong page; not written to the file. */
  selfGstin?: string;
  selfName?: string;
  flags: string[];
}

const GSTIN = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** Printed date → DD/MM/YYYY. Indian invoices are day-first; null if it cannot be read safely. */
export function invoiceDate(input: string): string | null {
  const t = input.trim().toLowerCase().replace(/(\d)(st|nd|rd|th)\b/g, '$1');
  let d: number, m: number, y: number;
  let r = t.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (r) [y, m, d] = [Number(r[1]), Number(r[2]), Number(r[3])];
  else if ((r = t.match(/^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{2}|\d{4})$/))) [d, m, y] = [Number(r[1]), Number(r[2]), Number(r[3])];
  else if ((r = t.match(/^(\d{1,2})[-/. ]+([a-z]{3})[a-z]*[-/., ]+(\d{2}|\d{4})$/))) [d, m, y] = [Number(r[1]), MONTHS.indexOf(r[2] ?? '') + 1, Number(r[3])];
  else return null;
  if (y < 100) y += 2000;
  if (m < 1 || m > 12 || d < 1 || d > new Date(Date.UTC(y, m, 0)).getUTCDate()) return null;
  return `${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}/${y}`;
}

const paise = (v: string) => (v.trim() ? parseInrToPaise(v) : null);

/** Recompute this row's checks (also after a person edits it). */
export function invoiceFlags(r: Omit<InvoiceRow, 'flags'>, side: InvoiceSide): string[] {
  const f: string[] = [];
  if (!r.date) f.push('Date missing or unreadable');
  if (!r.number) f.push(`${side === 'sales' ? 'Invoice' : 'Bill'} no missing`);
  if (!r.party) f.push(`${side === 'sales' ? 'Customer' : 'Supplier'} name missing`);
  if (r.gstin && !GSTIN.test(r.gstin)) f.push('GSTIN looks wrong');
  if (r.taxablePaise == null) f.push('Taxable value missing');
  if (r.totalPaise == null) f.push('Total missing');
  if ((r.cgstPaise || r.sgstPaise) && r.igstPaise) f.push('Both CGST/SGST and IGST');
  if (r.cgstPaise !== r.sgstPaise) f.push('CGST and SGST differ');
  if (r.taxablePaise != null && r.totalPaise != null) {
    const diff = r.totalPaise - (r.taxablePaise + r.cgstPaise + r.sgstPaise + r.igstPaise + r.cessPaise);
    if (diff !== 0) f.push(`Taxable + GST ≠ Total (off by ₹${(diff / 100).toFixed(2)})`);
  }
  return f;
}

/** Raw AI output → a row for one side. The party is the buyer on a sale and the seller on a purchase. */
export function normalizeInvoice(raw: InvoiceRaw, side: InvoiceSide, file: string): InvoiceRow {
  const party = side === 'sales' ? raw.buyer_name : raw.seller_name;
  const gstin = (side === 'sales' ? raw.buyer_gstin : raw.seller_gstin).replace(/\s/g, '').toUpperCase();
  const row: Omit<InvoiceRow, 'flags'> = {
    file,
    selfGstin: (side === 'sales' ? raw.seller_gstin : raw.buyer_gstin).replace(/\s/g, '').toUpperCase(),
    selfName: (side === 'sales' ? raw.seller_name : raw.buyer_name).trim(),
    date: invoiceDate(raw.invoice_date) ?? '',
    number: raw.invoice_no.trim(),
    party: party.trim(),
    gstin,
    hsn: raw.hsn.trim(),
    description: raw.description.trim(),
    taxablePaise: paise(raw.taxable_value),
    cgstPaise: paise(raw.cgst) ?? 0,
    sgstPaise: paise(raw.sgst) ?? 0,
    igstPaise: paise(raw.igst) ?? 0,
    cessPaise: paise(raw.cess) ?? 0,
    totalPaise: paise(raw.total),
  };
  // Round-off: the printed total is what the party pays (bank matching needs it), and GST is as printed, so the
  // round-off is folded into the taxable value. The Import page has no round-off column.
  const ro = paise(raw.round_off);
  if (ro && row.taxablePaise != null && row.totalPaise != null &&
      row.totalPaise - (row.taxablePaise + row.cgstPaise + row.sgstPaise + row.igstPaise + row.cessPaise) === ro) row.taxablePaise += ro;
  const flags = invoiceFlags(row, side);
  if (raw.is_credit_or_debit_note) flags.unshift('Credit/debit note: enter it in Books, not this file');
  else if (ro && flags.some((f) => f.startsWith('Taxable + GST'))) flags.push(`Bill has round-off ₹${(ro / 100).toFixed(2)}`);
  return { ...row, flags };
}

const WRONG_SIDE = 'Wrong page?';
/**
 * Spot bills uploaded on the wrong page. The client is whoever appears most often on "our" side (seller of sales,
 * buyer of purchases); a bill whose own side is someone else is flagged. Needs 3+ bills to have a clear majority.
 */
export function markWrongSide(rows: InvoiceRow[], side: InvoiceSide): InvoiceRow[] {
  const key = (r: InvoiceRow) => r.selfGstin || (r.selfName ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const counts = new Map<string, number>();
  for (const r of rows) if (key(r)) counts.set(key(r), (counts.get(key(r)) ?? 0) + 1);
  const [top, n] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0] ?? ['', 0];
  const clear = rows.length >= 3 && n > rows.length / 2;
  const other = side === 'sales' ? 'Purchase bills' : 'Sales invoices';
  return rows.map((r) => {
    const flags = r.flags.filter((f) => !f.startsWith(WRONG_SIDE));
    if (clear && key(r) && key(r) !== top)
      flags.unshift(`${WRONG_SIDE} ${side === 'sales' ? 'Seller' : 'Buyer'} is ${r.selfName || r.selfGstin}, not your client: looks like it belongs in ${other}`);
    return flags.length === r.flags.length && flags.every((f, i) => f === r.flags[i]) ? r : { ...r, flags };
  });
}
