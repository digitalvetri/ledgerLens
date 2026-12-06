/** Generates backend/eval/synthetic (harness self-test only). Run from backend/eval: `pnpm exec tsx make-synthetic.ts`. */
import { writeFileSync } from 'node:fs';
import { writeMockPng, type ExtractionInput } from '@ledgerlens/core';
import { writeMockPdf } from '@ledgerlens/core/mockpdf';
import { goodRaw } from '@ledgerlens/core/testutil';

const MESSAGE_TS = '2026-10-28T05:20:00Z';

const cases = [
  { name: 'syn_0001', raw: goodRaw({ utr: '330100000001', amount: '₹1,250.00' }), exp: { is_payment_screenshot: true, amount_paise: 125000, utr: '330100000001', txn_status: 'success' }, tags: ['phonepe'] },
  { name: 'syn_0002', raw: { default: goodRaw({ utr: '33010000000', field_confidence: { amount: 0.99, utr: 0.6, txn_datetime: 0.97, payer: 0.9, payee: 0.9, txn_status: 0.99 } }), 'claude-sonnet-5-5': goodRaw({ utr: '330100000002' }) }, exp: { is_payment_screenshot: true, amount_paise: 320000, utr: '330100000002', txn_status: 'success' }, tags: ['cropped_bottom'] },
  { name: 'syn_0003', raw: goodRaw({ txn_status: 'pending', utr: '330100000003' }), exp: { is_payment_screenshot: true, amount_paise: 320000, utr: '330100000003', txn_status: 'pending' }, tags: ['pending'] },
  { name: 'syn_0004', raw: { ...goodRaw(), is_payment_screenshot: false }, exp: { is_payment_screenshot: false }, tags: ['invoice'] },
];
for (const [i, c] of cases.entries()) {
  writeFileSync(`synthetic/${c.name}.png`, writeMockPng(c.raw as Parameters<typeof writeMockPng>[0], { seed: i + 1 }));
  writeFileSync(`synthetic/${c.name}.json`, JSON.stringify({ image: `${c.name}.png`, expected: c.exp, tags: c.tags, message_ts: MESSAGE_TS }, null, 2));
}

// ── §5.5 bills: printed, thermal, handwritten-style, PDF invoice, multi-total ──────────────────────────────────────
type Bill = NonNullable<ExtractionInput['bill']>;
const billConf = (amount = 0.97, date = 0.95) => ({ amount, utr: 0, txn_datetime: date, payer: 0, payee: 0.9, txn_status: 0 });
const billRaw = (bill: Partial<Bill>, over: Partial<ExtractionInput> = {}): ExtractionInput => ({
  is_payment_screenshot: false, document_type: 'bill', provider: 'other', txn_status: 'unknown', amount: null, txn_datetime: null,
  utr: null, upi_txn_id: null, payer: null, payee: null, remarks: null, screenshot_perspective: 'unknown',
  field_confidence: billConf(), issues: [],
  bill: {
    merchant_name: null, merchant_gstin: null, buyer_name: null, buyer_gstin: null, taxable_value: null, cgst: null, sgst: null, igst: null, bill_no: null, bill_date: null, total_amount: null, totals_seen: [],
    pay_mode_printed: null, card_last4: null, upi_ref: null, ...bill,
  },
  ...over,
});

interface BillCase {
  name: string;
  raw: ExtractionInput | { default: ExtractionInput; [model: string]: ExtractionInput };
  exp: Record<string, unknown>;
  tags: string[];
  pdf?: { title: string; lines: string[] };
  png?: { width: number; height: number };
  client_name?: string;
}

const bills: BillCase[] = [
  {
    name: 'syn_b001', tags: ['bill', 'printed'],
    raw: billRaw({ merchant_name: 'Sri Murugan Hardware', merchant_gstin: '33ABCDE1234F1Z5', bill_no: 'SMH/2231', bill_date: '27/10/2026', total_amount: '1,180.00', totals_seen: ['1,000.00', '1,180.00'], pay_mode_printed: 'cash' }),
    exp: { is_payment_screenshot: false, document_type: 'bill', amount_paise: 118000, bill_no: 'SMH/2231', pay_mode: 'cash' },
  },
  {
    name: 'syn_b002', tags: ['bill', 'thermal'], png: { width: 180, height: 640 },
    raw: billRaw({ merchant_name: 'ANNAPOORNA SWEETS', bill_no: '004512', bill_date: '26-Oct-26 19:42', total_amount: '450.00', totals_seen: ['428.57', '450.00'], pay_mode_printed: 'upi', upi_ref: '330112345678' }),
    exp: { is_payment_screenshot: false, document_type: 'bill', amount_paise: 45000, bill_no: '004512', pay_mode: 'upi' },
  },
  {
    name: 'syn_b003', tags: ['bill', 'handwritten'],
    raw: {
      default: billRaw({ merchant_name: 'Lakshmi Stores', bill_no: '57', bill_date: '25/10/26', total_amount: '760', totals_seen: ['760'] }, { field_confidence: billConf(0.7, 0.8) }),
      'claude-sonnet-5-5': billRaw({ merchant_name: 'Lakshmi Stores', bill_no: '57', bill_date: '25/10/26', total_amount: '760', totals_seen: ['760'] }, { field_confidence: billConf(0.93, 0.92) }),
    },
    exp: { is_payment_screenshot: false, document_type: 'bill', amount_paise: 76000, bill_no: '57' },
  },
  {
    name: 'syn_b004', tags: ['bill', 'pdf_invoice'],
    pdf: { title: 'TAX INVOICE — Kumar Yarns', lines: ['Invoice No: KY/26-27/0412', 'Date: 24 Oct 2026', 'Taxable value 25,000.00', 'IGST 18% 4,500.00', 'Grand Total 29,500.00', 'Payment: NEFT'] },
    raw: billRaw({ merchant_name: 'Kumar Yarns', merchant_gstin: '33AAAPK1234L1Z9', bill_no: 'KY/26-27/0412', bill_date: '24 Oct 2026', total_amount: '29,500.00', totals_seen: ['25,000.00', '4,500.00', '29,500.00'], pay_mode_printed: 'bank_transfer' }),
    exp: { is_payment_screenshot: false, document_type: 'bill', amount_paise: 2950000, bill_no: 'KY/26-27/0412', pay_mode: 'bank_transfer' },
  },
  {
    name: 'syn_b005', tags: ['bill', 'multi_total', 'printed'],
    raw: billRaw({ merchant_name: 'Ganesh Electricals', bill_no: 'GE-889', bill_date: '27/10/2026', total_amount: null, totals_seen: ['2,000.00', '2,360.00', '2,350.00'] }),
    exp: { is_payment_screenshot: false, document_type: 'bill', amount_paise: null, needs_review: true, flags: ['MULTI_TOTAL'] },
  },
  {
    name: 'syn_b006', tags: ['bill', 'multi_total', 'pdf_invoice'],
    pdf: { title: 'INVOICE — Vel Packaging', lines: ['Sub Total 8,400.00', 'Total 9,912.00', 'Less advance 2,000.00', 'Balance Due 7,912.00'] },
    raw: billRaw({ merchant_name: 'Vel Packaging', bill_no: 'VP/118', bill_date: '20/10/2026', total_amount: '9,900.00', totals_seen: ['8,400.00', '9,912.00', '7,912.00'] }),
    exp: { is_payment_screenshot: false, document_type: 'bill', amount_paise: 990000, needs_review: true, flags: ['MULTI_TOTAL'] },
  },
  {
    name: 'syn_b007', tags: ['bill', 'thermal'], png: { width: 200, height: 720 },
    raw: billRaw({ merchant_name: 'Reliance Smart', bill_no: '1029384756', bill_date: '27.10.2026 18:05', total_amount: '₹2,148.00', totals_seen: ['2,147.60', '2,148.00'], pay_mode_printed: 'card', card_last4: 'XXXX 4321' }),
    exp: { is_payment_screenshot: false, document_type: 'bill', amount_paise: 214800, pay_mode: 'card' },
  },
  {
    name: 'syn_b008', tags: ['bill', 'printed', 'no_date'],
    raw: billRaw({ merchant_name: 'City Xerox', bill_no: '311', bill_date: null, total_amount: '120.00', totals_seen: ['120.00'], pay_mode_printed: 'cash' }, { field_confidence: billConf(0.96, 0) }),
    exp: { is_payment_screenshot: false, document_type: 'bill', amount_paise: 12000, flags: ['DATE_MISSING'] },
  },
  {
    name: 'syn_b009', tags: ['bill', 'handwritten'],
    raw: billRaw({ merchant_name: 'Selvam Tea Stall', bill_no: null, bill_date: '27/10', total_amount: 'Rs. 340/-', totals_seen: ['340'] }, { field_confidence: billConf(0.9, 0.88) }),
    exp: { is_payment_screenshot: false, document_type: 'bill', amount_paise: 34000 },
  },
  {
    name: 'syn_b010', tags: ['bill', 'printed'],
    raw: billRaw({ merchant_name: 'Hotel Saravana Bhavan', bill_no: 'T12/0098', bill_date: '26 Oct 2026', total_amount: '846.00', totals_seen: ['805.24', '845.50', '846.00'], pay_mode_printed: 'upi' }),
    exp: { is_payment_screenshot: false, document_type: 'bill', amount_paise: 84600, bill_no: 'T12/0098', pay_mode: 'upi' },
  },
  {
    name: 'syn_b011', tags: ['bill', 'pdf_invoice', 'own_sales'], client_name: 'Ravi Textiles',
    pdf: { title: 'RAVI TEXTILES PVT LTD — Tax Invoice', lines: ['Bill to: Kumar Yarns', 'Invoice RT/2026/77 dated 22/10/2026', 'Grand Total 54,280.00'] },
    raw: billRaw({ merchant_name: 'RAVI TEXTILES PVT LTD', bill_no: 'RT/2026/77', bill_date: '22/10/2026', total_amount: '54,280.00', totals_seen: ['46,000.00', '54,280.00'] }),
    exp: { is_payment_screenshot: false, document_type: 'bill', amount_paise: 5428000, bill_no: 'RT/2026/77', direction: 'inflow' },
  },
  {
    name: 'syn_b012', tags: ['statement_photo'],
    raw: billRaw({}, { document_type: 'bank_statement', bill: null }),
    exp: { is_payment_screenshot: false, document_type: 'bank_statement' },
  },
];

for (const [i, c] of bills.entries()) {
  const file = c.pdf ? `${c.name}.pdf` : `${c.name}.png`;
  const bytes = c.pdf ? await writeMockPdf(c.raw, c.pdf) : writeMockPng(c.raw, { seed: 100 + i, ...c.png });
  writeFileSync(`synthetic/${file}`, bytes);
  const golden = { image: file, expected: c.exp, tags: c.tags, message_ts: MESSAGE_TS, ...(c.client_name ? { client_name: c.client_name } : {}) };
  writeFileSync(`synthetic/${c.name}.json`, JSON.stringify(golden, null, 2));
}
