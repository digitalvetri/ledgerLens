import { z } from 'zod';

/** Appendix B — verbatim. Cached (cache_control) on every call. */
export const SYSTEM_PROMPT = `You read pictures and PDFs sent to an Indian audit firm: UPI payment screenshots (Google Pay, PhonePe, Paytm,
BHIM, and bank apps) and shop bills / invoices. Record exactly what is visible by calling the record_upi_transaction tool
exactly once. First classify the document, then read it.
- document_type: "payment_screenshot" for a UPI/bank payment confirmation screen; "bill" for a shop bill, receipt,
  tax invoice or estimate (printed, thermal, handwritten or PDF); "bank_statement" for a bank statement or passbook page;
  "order" for a purchase order or sales order (titled Purchase Order / PO / Sales Order: an ORDER, not a bill — set bill=null);
  "other" for anything else (chat, photo, form). is_payment_screenshot is true only for "payment_screenshot".
- Copy values exactly as displayed. Do not calculate, convert, or reformat amounts or dates.
- If a field is not visible, cropped, or masked, return null. Never guess. Lower the field confidence when unsure.
- If fonts, alignment, or spacing look inconsistent in a way that suggests editing, add "edited_suspected".
- Confidence values are 0.0–1.0 and reflect how clearly the value is readable.
For a payment_screenshot (set bill=null):
- UTR is the 12-digit number labelled "UTR", "UPI Ref No", "UPI Reference ID" or, in some apps, "UPI transaction ID"
  when it is 12 digits. If an alphanumeric transaction ID is also shown, put it in upi_txn_id.
- txn_status: "success" only if the screen clearly shows a completed/successful payment.
- If more than one transaction is visible, add "multiple_transactions" to issues and record the most prominent one.
- screenshot_perspective: "sender" if the screen shows money paid/sent by the phone owner, "receiver" if received.
For a bill (fill bill; set the UPI fields amount, txn_datetime, utr, upi_txn_id, remarks to null, payer/payee names null,
provider "other", txn_status "unknown", screenshot_perspective "unknown"):
- merchant_name and merchant_gstin: the SELLER, as printed at the top of the bill; bill_no and bill_date as printed.
- buyer_name and buyer_gstin: the BUYER from "Bill to" / "Billed to" / "Buyer" / "Customer" / "M/s" (the party the bill
  is made out to), exactly as printed; "" if the bill names no buyer.
- taxable_value, cgst, sgst, igst: the bill's total taxable value and total CGST / SGST / IGST amounts as printed ("" if
  not printed). Copy them as shown; never compute them.
- total_amount is the grand total / net payable / amount paid. totals_seen lists EVERY total-like amount printed
  (sub total, taxable value, total, round off total, grand total, net payable, amount received), as strings, top to bottom.
- handwritten: true when the items or amounts are written by hand (a bill-book page, a slip, a scribbled expense note),
  even on a pre-printed bill form; false for a printed / thermal / computer bill.
- pay_mode_printed only if the bill prints how it was paid (cash, UPI, card, bank transfer/NEFT/IMPS, cheque), else "".
- Inside bill, use "" (empty string) for any field that is not printed.
  card_last4 if a card number is printed; upi_ref only if a 12-digit UPI reference is printed.
- field_confidence for a bill: amount = total_amount, txn_datetime = bill_date, payee = merchant_name; others 0.
For a bank_statement or other: set bill=null and the payment fields to null.
A photo of a bank cheque is "other" too, but fill amount, txn_datetime (the date written on the cheque, day first),
payer.name (who signed it / the account holder) and payee.name (the "Pay" line), with their confidence.`;

export const PROVIDERS = ['gpay', 'phonepe', 'paytm', 'bhim', 'bank_app', 'other'] as const;
export const TXN_STATUSES = ['success', 'failed', 'pending', 'unknown'] as const;
export const PERSPECTIVES = ['sender', 'receiver', 'unknown'] as const;
export const KNOWN_ISSUES = ['cropped', 'blurry', 'multiple_transactions', 'edited_suspected', 'non_english'] as const;
export const DOCUMENT_TYPES = ['payment_screenshot', 'bill', 'bank_statement', 'order', 'other'] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];
export const BILL_PAY_MODES = ['cash', 'upi', 'card', 'bank_transfer', 'cheque'] as const;
export type BillPayMode = (typeof BILL_PAY_MODES)[number];

const conf = z.coerce.number().catch(0).transform((n) => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0));
const nstr = z
  .string()
  .nullish()
  .transform((v) => (v == null || v.trim() === '' ? null : v.trim()));
const party = z
  .object({ name: nstr, vpa: nstr, account_masked: nstr, bank: nstr })
  .nullish()
  .transform((p) => p ?? { name: null, vpa: null, account_masked: null, bank: null });

/** §5.5 bill fields — strings exactly as printed; parsing happens in extraction/bill.ts. */
export const billSchema = z
  .object({
    merchant_name: nstr,
    merchant_gstin: nstr,
    buyer_name: nstr,
    buyer_gstin: nstr,
    taxable_value: nstr,
    cgst: nstr,
    sgst: nstr,
    igst: nstr,
    bill_no: nstr,
    bill_date: nstr,
    total_amount: nstr,
    totals_seen: z
      .array(z.string().nullish())
      .nullish()
      .transform((a) => (a ?? []).map((v) => (v ?? '').trim()).filter((v) => v !== '')),
    pay_mode_printed: z.enum(BILL_PAY_MODES).nullish().catch(null).transform((v) => v ?? null),
    card_last4: nstr,
    upi_ref: nstr,
    /** written by hand (a bill book page, a slip, a note); older readings lack it */
    handwritten: z.boolean().nullish().catch(null).transform((v) => v ?? false),
  })
  .nullish()
  .transform((b) => b ?? null);
export type BillRaw = NonNullable<z.output<typeof billSchema>>;

/**
 * §8.2 structured output, parsed leniently (unknown enum values fall back rather than failing the capture).
 * `document_type` defaults to 'payment_screenshot' (or 'other' when is_payment_screenshot=false) so payloads written
 * before §5.5 keep parsing; `is_payment_screenshot` is then coerced to `document_type === 'payment_screenshot'`.
 */
export const extractionSchema = z.object({
  is_payment_screenshot: z.boolean().optional(),
  document_type: z.enum(DOCUMENT_TYPES).optional().catch(undefined),
  bill: billSchema,
  provider: z.enum(PROVIDERS).catch('other'),
  txn_status: z.enum(TXN_STATUSES).catch('unknown'),
  amount: nstr,
  txn_datetime: nstr,
  utr: nstr,
  upi_txn_id: nstr,
  payer: party,
  payee: party,
  remarks: nstr,
  screenshot_perspective: z.enum(PERSPECTIVES).catch('unknown'),
  field_confidence: z
    .object({ amount: conf, utr: conf, txn_datetime: conf, payer: conf, payee: conf, txn_status: conf })
    .partial()
    .nullish()
    .transform((f) => ({
      amount: f?.amount ?? 0,
      utr: f?.utr ?? 0,
      txn_datetime: f?.txn_datetime ?? 0,
      payer: f?.payer ?? 0,
      payee: f?.payee ?? 0,
      txn_status: f?.txn_status ?? 0,
    })),
  issues: z.array(z.string()).nullish().transform((a) => a ?? []),
}).refine((o) => o.is_payment_screenshot !== undefined || o.document_type !== undefined, {
  message: 'is_payment_screenshot or document_type is required',
  path: ['is_payment_screenshot'],
}).transform(({ is_payment_screenshot, document_type, bill, ...rest }) => {
  const docType: DocumentType = document_type ?? (is_payment_screenshot === false ? 'other' : 'payment_screenshot');
  return { ...rest, is_payment_screenshot: docType === 'payment_screenshot', document_type: docType, bill };
});

export type ExtractionRaw = z.output<typeof extractionSchema>;
export type ExtractionInput = z.input<typeof extractionSchema>;

const nullableString = (description: string) => ({ type: ['string', 'null'], description });
const partySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['name', 'vpa', 'account_masked', 'bank'],
  properties: {
    name: nullableString('Name as shown'),
    vpa: nullableString('UPI ID / VPA, e.g. name@okicici'),
    account_masked: nullableString('Masked account as shown, e.g. XXXX1234'),
    bank: nullableString('Bank name as shown'),
  },
};
const confNum = { type: 'number', description: '0.0–1.0 readability confidence' };
/**
 * Inside bill, a field that is not printed is "" (parsed to null by `nstr`), not null: the API caps a strict tool at
 * 16 nullable/union parameters, and payment + party fields already use 13 of them.
 */
const blankString = (description: string) => ({ type: 'string', description: `${description}; "" if not printed` });
const billToolSchema = {
  anyOf: [
    {
      type: 'object',
      additionalProperties: false,
      required: [
        'merchant_name', 'merchant_gstin', 'buyer_name', 'buyer_gstin', 'taxable_value', 'cgst', 'sgst', 'igst',
        'bill_no', 'bill_date', 'total_amount', 'totals_seen', 'pay_mode_printed', 'card_last4', 'upi_ref', 'handwritten',
      ],
      properties: {
        merchant_name: blankString('Shop / seller name as printed at the top'),
        merchant_gstin: blankString('Seller GSTIN as printed (15 characters)'),
        buyer_name: blankString('Buyer name from "Bill to" / "Billed to" / "Buyer" / "Customer", as printed'),
        buyer_gstin: blankString('Buyer GSTIN as printed (15 characters)'),
        taxable_value: blankString('Total taxable value as printed'),
        cgst: blankString('Total CGST amount as printed'),
        sgst: blankString('Total SGST amount as printed'),
        igst: blankString('Total IGST amount as printed'),
        bill_no: blankString('Bill / invoice number as printed'),
        bill_date: blankString("Bill date exactly as printed, e.g. '27/10/2026'"),
        total_amount: blankString("Grand total / net payable exactly as printed, e.g. '1,250.00'"),
        totals_seen: {
          type: 'array',
          items: { type: 'string' },
          description: 'Every total-like amount printed (sub total, tax total, round off, grand total, net payable), as shown',
        },
        pay_mode_printed: { type: 'string', enum: [...BILL_PAY_MODES, ''], description: 'Payment mode only if printed, else ""' },
        card_last4: blankString('Last 4 digits of a printed card number'),
        upi_ref: blankString('12-digit UPI reference if printed'),
        handwritten: { type: 'boolean', description: 'true if the amounts / items are written by hand (bill-book page, slip, note), false if printed' },
      },
    },
    { type: 'null' },
  ],
  description: 'Bill / invoice fields — only when document_type is "bill", otherwise null',
};

/** Anthropic tool definition (strict: schema-valid input guaranteed). */
export const RECORD_UPI_TOOL = {
  name: 'record_upi_transaction',
  description:
    'Classify the document (document_type), then record it exactly as displayed: the single UPI/bank payment for a ' +
    'payment screenshot, or the bill fields (grand total as total_amount, every total-like amount in totals_seen) for a ' +
    'bill or invoice. Always call this tool exactly once.',
  strict: true,
  input_schema: {
    type: 'object' as const,
    additionalProperties: false,
    required: [
      'document_type', 'is_payment_screenshot', 'bill', 'provider', 'txn_status', 'amount', 'txn_datetime', 'utr', 'upi_txn_id', 'payer',
      'payee', 'remarks', 'screenshot_perspective', 'field_confidence', 'issues',
    ],
    properties: {
      document_type: { type: 'string', enum: [...DOCUMENT_TYPES] },
      is_payment_screenshot: { type: 'boolean', description: 'true only when document_type is "payment_screenshot"' },
      bill: billToolSchema,
      provider: { type: 'string', enum: [...PROVIDERS] },
      txn_status: { type: 'string', enum: [...TXN_STATUSES] },
      amount: nullableString("Amount exactly as shown, e.g. '1,250.00'"),
      txn_datetime: nullableString("Date/time exactly as shown, e.g. '27 Oct 2026, 4:12 pm'"),
      utr: nullableString('12 digits labelled UTR / UPI Ref No / UPI transaction ID (numeric)'),
      upi_txn_id: nullableString('Alphanumeric transaction ID if separate from UTR'),
      payer: partySchema,
      payee: partySchema,
      remarks: nullableString('Note/remarks/message as shown'),
      screenshot_perspective: { type: 'string', enum: [...PERSPECTIVES] },
      field_confidence: {
        type: 'object',
        additionalProperties: false,
        required: ['amount', 'utr', 'txn_datetime', 'payer', 'payee', 'txn_status'],
        properties: {
          amount: confNum, utr: confNum, txn_datetime: confNum, payer: confNum, payee: confNum, txn_status: confNum,
        },
      },
      issues: {
        type: 'array',
        items: { type: 'string' },
        description: `Any of: ${KNOWN_ISSUES.join(', ')}, or other short snake_case issue codes`,
      },
    },
  },
};

/** An ExtractionRaw for a non-payment image. */
export function notPaymentRaw(): ExtractionRaw {
  return extractionSchema.parse({
    is_payment_screenshot: false, document_type: 'other', bill: null, provider: 'other', txn_status: 'unknown', amount: null, txn_datetime: null,
    utr: null, upi_txn_id: null, payer: null, payee: null, remarks: null, screenshot_perspective: 'unknown',
    field_confidence: {}, issues: [],
  });
}
