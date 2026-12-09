import type { ExtractionInput } from './extraction/schema';

/** A clean, auto-approvable GPay-style extraction (test helper). */
export function goodRaw(over: Partial<ExtractionInput> = {}): ExtractionInput {
  return {
    is_payment_screenshot: true,
    provider: 'phonepe',
    txn_status: 'success',
    amount: '₹3,200.00',
    txn_datetime: '28 Oct 2026, 10:41 am',
    utr: '330198765432',
    upi_txn_id: null,
    payer: { name: 'Ravi Textiles', vpa: 'ravitex@okhdfc', account_masked: null, bank: 'HDFC Bank' },
    payee: { name: 'Kumar Yarns', vpa: 'kumaryarns@okicici', account_masked: 'XXXX1234', bank: 'ICICI Bank' },
    remarks: 'Inv 2231',
    screenshot_perspective: 'sender',
    field_confidence: { amount: 0.99, utr: 0.97, txn_datetime: 0.97, payer: 0.93, payee: 0.9, txn_status: 0.99 },
    issues: [],
    ...over,
  };
}

type Bill = NonNullable<ExtractionInput['bill']>;
export const billConf = (amount = 0.97, date = 0.95) => ({ amount, utr: 0, txn_datetime: date, payer: 0, payee: 0.9, txn_status: 0 });
/** A shop bill / invoice extraction (document_type 'bill'); strings as printed. Test + seed helper. */
export const billRaw = (bill: Partial<Bill>, over: Partial<ExtractionInput> = {}): ExtractionInput => ({
  is_payment_screenshot: false,
  document_type: 'bill',
  provider: 'other',
  txn_status: 'unknown',
  amount: null,
  txn_datetime: null,
  utr: null,
  upi_txn_id: null,
  payer: null,
  payee: null,
  remarks: null,
  screenshot_perspective: 'unknown',
  field_confidence: billConf(),
  issues: [],
  bill: { merchant_name: null, merchant_gstin: null, buyer_name: null, buyer_gstin: null, taxable_value: null, cgst: null, sgst: null, igst: null, bill_no: null, bill_date: null, total_amount: null, totals_seen: [], pay_mode_printed: null, card_last4: null, upi_ref: null, ...bill },
  ...over,
});
/** Any other picture (selfie, product photo) — document_type 'other'. */
export const otherRaw = (over: Partial<ExtractionInput> = {}): ExtractionInput => ({ ...billRaw({}), document_type: 'other', bill: null, ...over });
