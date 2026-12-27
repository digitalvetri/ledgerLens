/** The row(s) of an Excel / CSV register an entry was made from, to check the entry against (Review). Pure. */
import { isoOf } from './doc-facts';
import { parseInrToPaise } from './money';
import { registerColumns, registerInvoices, type Col } from './register-invoices';

/** A cell with its heading. `check`: what the entry is held for is in this cell (or missing from it). */
export interface RowCell { heading: string; value: string; check: boolean }
export interface SourceRow { sheet: string; cells: RowCell[] }

const TAX: Col[] = ['taxable', 'untaxed', 'cgst', 'sgst', 'igst', 'cess', 'round', 'charges', 'total'];
/** flag → the columns it is about */
const ABOUT: Record<string, Col[]> = {
  PARTY_MISSING: ['party'], PARTY_UNCLEAR: ['party'], BILL_TOTAL_MISSING: ['total'], AMOUNT_MISSING: ['total'], AMOUNT_INFERRED: ['total'], MULTI_TOTAL: ['total'],
  INVOICE_TAX_MISMATCH: TAX, INVOICE_NO_MISSING: ['no'], DUP_INVOICE: ['no'], INVOICE_DATE_MISSING: ['date'], DATE_MISSING: ['date'], DATE_FUTURE: ['date'], GSTIN_FORMAT: ['gstin'], GSTIN_CONFLICT: ['gstin', 'party'],
};
const key = (v: unknown) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const letter = (i: number): string => (i < 26 ? '' : letter(Math.floor(i / 26) - 1)) + String.fromCharCode(65 + (i % 26));

/**
 * Found by the invoice number; one number on several rows is told apart by amount, then by date. An entry with no number
 * needs both its amount and its date to agree. What still fits equally is all returned (at most five), never picked from.
 */
export function registerRows(sheets: { name: string; rows: string[][] }[], entry: { no: string | null; date: string | null; paise: number | null }, flags: string[]): SourceRow[] {
  const about = new Set(flags.flatMap((f) => ABOUT[f] ?? []));
  const all = sheets.flatMap((s) => {
    const head = registerInvoices(s.rows, 'sales', { name: '' }).headerRow;
    if (head == null) return [];
    const headings = s.rows[head - 1]!;
    const cols = registerColumns(headings);
    const colOf = (k: Col) => [...cols].find(([, x]) => x === k)?.[0];
    const at = (r: string[], k: Col) => { const c = colOf(k); return c == null ? '' : String(r[c] ?? '').trim(); };
    return s.rows.slice(head).map((r) => ({
      no: key(at(r, 'no')), date: isoOf(at(r, 'date')),
      amounts: [...cols].filter(([, k]) => TAX.includes(k)).map(([c]) => Math.abs(parseInrToPaise(String(r[c] ?? '')) ?? 0)),
      row: (): SourceRow => ({
        sheet: s.name,
        cells: Array.from({ length: Math.max(headings.length, r.length) }, (_, c) => ({ heading: String(headings[c] ?? '').trim(), value: String(r[c] ?? '').trim(), kind: cols.get(c), c }))
          .filter((x) => x.heading || x.value)
          .map((x) => ({ heading: x.heading || `Column ${letter(x.c)}`, value: x.value, check: !!x.kind && about.has(x.kind) && (!!x.value || x.kind === 'total' || !TAX.includes(x.kind)) })),
      }),
    }));
  });
  const sameAmount = (x: (typeof all)[number]) => entry.paise != null && entry.paise !== 0 && x.amounts.includes(Math.abs(entry.paise));
  const sameDate = (x: (typeof all)[number]) => !!entry.date && x.date === entry.date;
  const no = key(entry.no);
  let hits = no ? all.filter((x) => x.no === no) : all.filter((x) => sameAmount(x) && sameDate(x));
  // The number may have been corrected in Review since: the amount and date then find the row.
  if (no && !hits.length) hits = all.filter((x) => sameAmount(x) && sameDate(x));
  for (const same of [sameAmount, sameDate]) if (hits.length > 1 && hits.some(same)) hits = hits.filter(same);
  return hits.slice(0, 5).map((x) => x.row());
}
