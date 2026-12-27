import type { ImportTarget, MappableField } from './bookkeeping';

// ════════════════════════════════════════════════════════════════════
// Header → field auto-mapper.
//
// Mapping fifteen columns by hand is tedious and most clients name their
// headers the same way: "DATE", "BILL DATE", "INVOICE NO", "CGST",
// "TAXABLE VALUE", "TOTAL", … The matcher normalises each header
// (lowercase, strip punctuation, collapse whitespace) and picks the
// first field whose pattern matches.
//
// Target-aware: on a sales register, a bare "NAME" / "PARTY" is a
// Customer; on a purchase register, a Supplier. Receipt rows come from
// customers, payment rows go to suppliers.
//
// Unknown headers (company-specific columns like "Done by", "Stage",
// "Export", "Charges") stay `ignore` by design — the operator can
// still override per column.
// ════════════════════════════════════════════════════════════════════

/** Case-insensitive, punctuation-insensitive header comparison.
 *  Canonicalises "Invoice No.", "INVOICE NO", "invoice-no" to
 *  "invoice no" so one pattern catches all three. */
function normalizeHeader(raw: string): string {
  return raw.toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

interface HeaderRule {
  field: MappableField;
  /** Regex that matches the NORMALISED header. Patterns run in order; the
   *  first match wins, so put specific rules before generic ones (e.g.
   *  "bill date" before "bill no", "foreign amount" before "amount"). */
  pattern: RegExp;
  /** When set, this rule only fires for the listed register targets.
   *  Omit to apply to every target. */
  onlyFor?: ImportTarget[];
}

const HEADER_RULES: HeaderRule[] = [
  // Identity
  { field: 'date', pattern: /\b(bill|invoice|voucher|txn|transaction|entry|posting)?\s*date\b/ },
  { field: 'voucher_no', pattern: /\bvoucher\s*(no|number|#)?\b/ },
  { field: 'invoice_no', pattern: /\binvoice\s*(no|number|#)?\b/ },
  { field: 'bill_no', pattern: /\bbill\s*(no|number|#)?\b/ },
  { field: 'reference_no', pattern: /\b(ref(erence)?|po|order|docket)\s*(no|number|#)?\b/ },
  { field: 'narration', pattern: /\b(narration|remarks?|notes?)\b/ },
  { field: 'description', pattern: /\b(description|particulars|project\s*name)\b/ },

  // Party
  { field: 'customer', pattern: /\b(customer|client|party\s*name|name|buyer|consignee)\b/,
    onlyFor: ['sales_register', 'receipt_register'] },
  { field: 'supplier', pattern: /\b(supplier|vendor|party\s*name|name|seller)\b/,
    onlyFor: ['purchase_register', 'payment_register'] },
  { field: 'gstin', pattern: /\b(gstin|gst\s*(no|number))\b/ },
  { field: 'place_of_supply', pattern: /\b(place\s*of\s*supply|pos|state\s*code)\b/ },
  { field: 'reverse_charge', pattern: /\b(reverse\s*charge|rcm)\b/ },

  // Amounts
  { field: 'currency', pattern: /\b(currency|curr|ccy)\b/ },
  { field: 'foreign_amount', pattern: /\b(foreign\s*(amount|amt)?|fcy(\s*amt)?)\b/ },
  { field: 'exchange_rate', pattern: /\b(exchange\s*rate|fx\s*rate|conversion\s*rate)\b/ },
  { field: 'amount_inr', pattern: /\b(amount\s*inr|amt\s*inr|inr\s*amount|inr\s*value)\b/ },
  { field: 'taxable_value', pattern: /\b(taxable\s*(value|amt|amount)?|basic|net\s*(value|amt|amount)?)\b/ },
  { field: 'discount', pattern: /\b(disc(ount)?)\b/ },
  { field: 'freight', pattern: /\b(freight|shipping|transport|packing|handling|other\s*charges?)\b/ },
  { field: 'round_off', pattern: /\b(round\s*off|roundoff)\b/ },
  { field: 'total', pattern: /\b(total|grand\s*total|invoice\s*total|net\s*total|bill\s*total|amt|amount)\b/ },

  // Taxes
  { field: 'cgst', pattern: /\bc\s*gst\b/ },
  { field: 'sgst', pattern: /\b(s|u(tgs?t)?)\s*gst\b/ },
  { field: 'igst', pattern: /\bi\s*gst\b/ },
  { field: 'cess', pattern: /\bcess\b/ },
  { field: 'tds', pattern: /\btds\b/ },
  { field: 'tcs', pattern: /\btcs\b/ },

  // Line item
  { field: 'item_name', pattern: /\b(item(\s*name)?|product|description\s*of\s*goods)\b/ },
  { field: 'hsn', pattern: /\bhsn(\s*code)?\b/ },
  { field: 'sac', pattern: /\bsac(\s*code)?\b/ },
  { field: 'quantity', pattern: /\b(qty|quantity|units?)\b/ },
  { field: 'rate', pattern: /\b(rate|unit\s*price|price)\b/ },
  { field: 'unit', pattern: /\b(unit|uom|uqc)\b/ },

  // Ledger routing
  { field: 'sales_ledger', pattern: /\b(sales\s*ledger|sales\s*account)\b/ },
  { field: 'purchase_ledger', pattern: /\b(purchase\s*ledger|purchase\s*account)\b/ },
  { field: 'party_ledger', pattern: /\b(party\s*ledger|ledger\s*(name)?)\b/ },
  { field: 'bank_ledger', pattern: /\b(bank\s*(ledger|account)|bank)\b/ },
  { field: 'cash_ledger', pattern: /\bcash\s*(ledger|account|in\s*hand)?\b/ },
];

/** Pick the best field for one Excel header, given the target register.
 *  Returns null when no rule matches. Returns the first successful
 *  match, so HEADER_RULES order is the tiebreaker. */
function guessFieldFromHeader(header: string, target: ImportTarget): MappableField | null {
  const n = normalizeHeader(header);
  if (!n) return null;
  for (const rule of HEADER_RULES) {
    if (rule.onlyFor && !rule.onlyFor.includes(target)) continue;
    if (rule.pattern.test(n)) return rule.field;
  }
  return null;
}

/** Produce an auto-mapping for every column in the sheet. Headers that
 *  match multiple fields take whichever rule sits earlier in
 *  HEADER_RULES; headers that match no rule are dropped (left as
 *  `ignore` by the caller). */
export function autoMapColumns(
  columns: string[],
  headerRow: string[],
  target: ImportTarget,
): Record<string, MappableField> {
  const out: Record<string, MappableField> = {};
  // Track which fields have already been claimed so two columns with the
  // same shape ("Currency Vaue" × 2, or "Amount" × 2) don't collide — a
  // duplicate map produces a server 400 anyway. First column wins.
  const claimed = new Set<MappableField>();
  for (let i = 0; i < columns.length; i++) {
    const field = guessFieldFromHeader(headerRow[i] ?? '', target);
    if (!field || field === 'ignore') continue;
    if (claimed.has(field)) continue;
    out[columns[i]!] = field;
    claimed.add(field);
  }
  return out;
}
