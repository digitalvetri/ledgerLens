import { z } from 'zod';

/** Appendix B — verbatim. Cached (cache_control) on every call. */
export const SYSTEM_PROMPT = `You read Indian UPI payment screenshots (Google Pay, PhonePe, Paytm, BHIM, and bank apps) for an audit firm.
Record exactly what is visible by calling the record_upi_transaction tool. Rules:
- Copy values exactly as displayed. Do not calculate, convert, or reformat amounts or dates.
- UTR is the 12-digit number labelled "UTR", "UPI Ref No", "UPI Reference ID" or, in some apps, "UPI transaction ID"
  when it is 12 digits. If an alphanumeric transaction ID is also shown, put it in upi_txn_id.
- If a field is not visible, cropped, or masked, return null. Never guess. Lower the field confidence when unsure.
- txn_status: "success" only if the screen clearly shows a completed/successful payment.
- If the image is not a UPI/bank payment confirmation (e.g. invoice, chat, photo), set is_payment_screenshot=false
  and return nulls.
- If more than one transaction is visible, add "multiple_transactions" to issues and record the most prominent one.
- If fonts, alignment, or spacing look inconsistent in a way that suggests editing, add "edited_suspected".
- screenshot_perspective: "sender" if the screen shows money paid/sent by the phone owner, "receiver" if received.
- Confidence values are 0.0–1.0 and reflect how clearly the value is readable.`;

export const PROVIDERS = ['gpay', 'phonepe', 'paytm', 'bhim', 'bank_app', 'other'] as const;
export const TXN_STATUSES = ['success', 'failed', 'pending', 'unknown'] as const;
export const PERSPECTIVES = ['sender', 'receiver', 'unknown'] as const;
export const KNOWN_ISSUES = ['cropped', 'blurry', 'multiple_transactions', 'edited_suspected', 'non_english'] as const;

const conf = z.coerce.number().catch(0).transform((n) => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0));
const nstr = z
  .string()
  .nullish()
  .transform((v) => (v == null || v.trim() === '' ? null : v.trim()));
const party = z
  .object({ name: nstr, vpa: nstr, account_masked: nstr, bank: nstr })
  .nullish()
  .transform((p) => p ?? { name: null, vpa: null, account_masked: null, bank: null });

/** §8.2 structured output, parsed leniently (unknown enum values fall back rather than failing the capture). */
export const extractionSchema = z.object({
  is_payment_screenshot: z.boolean(),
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

/** Anthropic tool definition (strict: schema-valid input guaranteed). */
export const RECORD_UPI_TOOL = {
  name: 'record_upi_transaction',
  description:
    'Record the single UPI/bank payment shown in the screenshot exactly as displayed. Always call this tool exactly once.',
  strict: true,
  input_schema: {
    type: 'object' as const,
    additionalProperties: false,
    required: [
      'is_payment_screenshot', 'provider', 'txn_status', 'amount', 'txn_datetime', 'utr', 'upi_txn_id', 'payer',
      'payee', 'remarks', 'screenshot_perspective', 'field_confidence', 'issues',
    ],
    properties: {
      is_payment_screenshot: { type: 'boolean' },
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
    is_payment_screenshot: false, provider: 'other', txn_status: 'unknown', amount: null, txn_datetime: null,
    utr: null, upi_txn_id: null, payer: null, payee: null, remarks: null, screenshot_perspective: 'unknown',
    field_confidence: {}, issues: [],
  });
}
