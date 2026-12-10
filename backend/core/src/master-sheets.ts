/**
 * Master sheets a client sends with its books, told by their columns (no AI):
 * - a company profile: "Field | Value" rows giving the business name and its GSTIN;
 * - a party master: a list of customers / suppliers with their GSTINs and no amounts.
 * Both are kept as reference; a company profile that is the client's own also gives the client's GSTIN.
 */
type Cell = string | number | boolean | Date | null | undefined;
type Sheet = { rows: Cell[][] };

const GSTIN = /\b(\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z])\b/;
const txt = (c: Cell) => (c == null ? '' : c instanceof Date ? c.toISOString() : String(c)).replace(/\s+/g, ' ').trim();

export interface CompanyProfile { name: string; gstin: string; state?: string }

/** A "Field | Value" sheet naming a business and its GSTIN, or null. */
export function companyProfile(sheets: Sheet[]): CompanyProfile | null {
  for (const sh of sheets) {
    const pairs = sh.rows.map((r) => r.map(txt).filter(Boolean)).filter((r) => r.length);
    if (pairs.length < 2 || pairs.some((r) => r.length > 3)) continue; // a table, not a profile
    let name = '', gstin = '', state = '';
    for (const [k = '', v = ''] of pairs) {
      const key = k.toLowerCase().replace(/\(.*?\)/g, '').trim();
      if (!name && /^(company|business|legal|trade|firm)?\s*name$/.test(key)) name = v;
      else if (!gstin && /^gstin|^gst (no|number)/.test(key)) gstin = v.toUpperCase().match(GSTIN)?.[1] ?? '';
      else if (!state && key === 'state') state = v;
    }
    if (name && gstin) return { name, gstin, ...(state ? { state } : {}) };
  }
  return null;
}

/** A customer / supplier list with GSTINs and no money columns (a master, not an outstanding list). */
export function isPartyMaster(sheets: Sheet[]): boolean {
  return sheets.some((sh) => {
    const header = sh.rows.find((r) => r.filter((c) => txt(c)).length >= 2)?.map((c) => txt(c).toLowerCase()) ?? [];
    const named = header.some((h) => /^((customer|supplier|party|vendor)( name)?|name)$/.test(h));
    const gst = header.some((h) => /gstin|gst no/.test(h));
    // Money columns make it an outstanding / balance list. "Credit days" / "Credit limit" are terms, not amounts.
    // Tax / invoice columns make it a register of invoices ("Taxable", "CGST", "Inv Value", "Inv No").
    const money = header.some((h) => /amount|balance|outstanding|opening|closing|total|₹|taxable|\b(cgst|sgst|igst|value)\b/.test(h) || /^(debit|credit|dr|cr)$/.test(h)
      || /^(inv(oice)?|bill|voucher|vch)\.? ?(no|number|#)\.?$/.test(h));
    return named && gst && !money;
  });
}
