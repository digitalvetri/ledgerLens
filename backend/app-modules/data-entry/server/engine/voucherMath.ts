/**
 * Invoice / note arithmetic shared by the voucher editor (browser) and the posting engine (server), so both compute
 * the same paise. Pure: no imports, safe to bundle into the UI.
 */

/** GST state code of a GSTIN ("33AAAPL1234C1Z5" → "33"), or null. */
export function gstinState(gstin: string | null | undefined): string | null {
  const s = String(gstin ?? '').trim().slice(0, 2);
  return /^\d{2}$/.test(s) ? s : null;
}

/** Place of supply / state as a 2-digit code: "33", "33-Tamil Nadu", or a GSTIN. */
export function stateCode(v: string | null | undefined): string | null {
  const m = /^\s*(\d{2})/.exec(String(v ?? ''));
  return m ? m[1]! : null;
}

export type Flow = 'outward' | 'inward';

/** sales / credit note = the company supplies (outward); purchase / debit note = the party supplies (inward). */
export function flowOf(voucherTypeCode: string | null | undefined): Flow | null {
  if (voucherTypeCode === 'sales' || voucherTypeCode === 'credit_note' || voucherTypeCode === 'sales_order') return 'outward';
  if (voucherTypeCode === 'purchase' || voucherTypeCode === 'debit_note' || voucherTypeCode === 'purchase_order') return 'inward';
  return null;
}

/**
 * Inter-state = the SUPPLIER's state differs from the place of supply (IGST Act s.7–8).
 * Outward: supplier = the company; place of supply defaults to the buyer's state (party GSTIN).
 * Inward: supplier = the party; place of supply defaults to the company's state.
 * null = not decidable (a state is unknown) — the caller must not guess.
 */
export function isInterState(o: { flow: Flow; companyState: string | null; partyState: string | null; placeOfSupply?: string | null }): boolean | null {
  const supplier = o.flow === 'outward' ? o.companyState : o.partyState;
  const pos = stateCode(o.placeOfSupply) ?? (o.flow === 'outward' ? o.partyState : o.companyState);
  if (!supplier || !pos) return null;
  return supplier !== pos;
}

/** GST on a taxable value: CGST = SGST = half the rate each (each rounded), or IGST at the full rate. */
export function splitTax(taxablePaise: number, rateBp: number, interState: boolean) {
  if (!rateBp || !taxablePaise) return { cgst_paise: 0, sgst_paise: 0, igst_paise: 0 };
  if (interState) return { cgst_paise: 0, sgst_paise: 0, igst_paise: Math.round((taxablePaise * rateBp) / 10_000) };
  const half = Math.round((taxablePaise * rateBp) / 20_000);
  return { cgst_paise: half, sgst_paise: half, igst_paise: 0 };
}

/** A price that already includes GST → its taxable value (the tax is the rest). */
export function taxableFromInclusive(inclusivePaise: number, rateBp: number): number {
  return rateBp ? Math.round((inclusivePaise * 10_000) / (10_000 + rateBp)) : inclusivePaise;
}

/** Line value: qty × rate − discount%, in paise (qty in thousandths). */
export function lineValue(ratePaise: number, qtyMilli: number, discountPct: number): number {
  const gross = Math.round((ratePaise * qtyMilli) / 1000);
  return gross - Math.round((gross * (discountPct || 0)) / 100);
}

/**
 * Which side each line of an invoice or note goes:
 *   Sales        Dr Customer   · Cr Sales     · Cr Output GST
 *   Credit Note  Dr Sales      · Dr Output GST · Cr Customer      (goods returned by a customer)
 *   Purchase     Dr Purchase   · Dr Input GST  · Cr Supplier
 *   Debit Note   Dr Supplier   · Cr Purchase  · Cr Input GST      (goods returned to a supplier)
 */
export const NOTE_SIDES: Record<string, { party: 'dr' | 'cr'; trade: 'dr' | 'cr'; tax: 'dr' | 'cr'; tradeGroup: 'Sales Accounts' | 'Purchase Accounts'; gstDirection: 'output' | 'input' }> = {
  sales: { party: 'dr', trade: 'cr', tax: 'cr', tradeGroup: 'Sales Accounts', gstDirection: 'output' },
  credit_note: { party: 'cr', trade: 'dr', tax: 'dr', tradeGroup: 'Sales Accounts', gstDirection: 'output' },
  purchase: { party: 'cr', trade: 'dr', tax: 'dr', tradeGroup: 'Purchase Accounts', gstDirection: 'input' },
  debit_note: { party: 'dr', trade: 'cr', tax: 'cr', tradeGroup: 'Purchase Accounts', gstDirection: 'input' },
};

/** Round-off larger than this (₹1) is not a round-off: it is an unexplained difference. */
export const ROUND_OFF_LIMIT_PAISE = 100;
