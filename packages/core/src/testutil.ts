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
