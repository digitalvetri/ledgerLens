import { z } from 'zod';

/** §6.4 — cached (cache_control) on every StatementExtractor call. */
export const STATEMENT_SYSTEM_PROMPT = `You read Indian bank statements (PDF exports, scanned pages, passbook photos) for an audit firm.
Record exactly what is visible by calling the record_bank_statement tool exactly once. Rules:
- Copy values exactly as displayed. Do not calculate, convert, reformat, or total anything. Amounts and dates are strings.
- bank_name, account_masked (account number as shown, masked or not), period_from / period_to (statement period),
  opening_balance and closing_balance as printed in the header or summary. Null when not shown.
- lines: one entry per transaction row, top to bottom, across all pages. date = the transaction/value date shown first;
  narration = the full description (join wrapped lines with a space); ref = cheque/reference number column if any;
  debit = withdrawal amount, credit = deposit amount (null for the empty side); balance = running balance as shown,
  keeping any "Dr"/"Cr" suffix.
- Do not include "Opening balance", "Closing balance", page totals, or carried-forward rows as lines.
- If a value is not visible, cropped, or unreadable, return null. Never guess.
- issues: short snake_case codes for problems, e.g. cropped, blurry, page_missing, handwritten, columns_unclear,
  not_a_statement, edited_suspected.`;

const nstr = z
  .string()
  .nullish()
  .transform((v) => (v == null || v.trim() === '' ? null : v.trim()));

export const statementLineRawSchema = z.object({
  date: nstr,
  narration: nstr,
  ref: nstr,
  debit: nstr,
  credit: nstr,
  balance: nstr,
});

/** Lenient parse of the record_bank_statement tool input (also used for mock payloads). */
export const statementExtractionSchema = z.object({
  bank_name: nstr,
  account_masked: nstr,
  period_from: nstr,
  period_to: nstr,
  opening_balance: nstr,
  closing_balance: nstr,
  lines: z
    .array(statementLineRawSchema)
    .nullish()
    .transform((a) => a ?? []),
  issues: z
    .array(z.string())
    .nullish()
    .transform((a) => a ?? []),
});

export type StatementExtractionRaw = z.output<typeof statementExtractionSchema>;
export type StatementExtractionInput = z.input<typeof statementExtractionSchema>;
export type StatementLineRaw = z.output<typeof statementLineRawSchema>;

const nullableString = (description: string) => ({ type: ['string', 'null'], description });

/** Anthropic tool definition (strict: schema-valid input guaranteed). */
export const RECORD_BANK_STATEMENT_TOOL = {
  name: 'record_bank_statement',
  description:
    'Record the bank statement exactly as displayed: header (bank, account, period, opening/closing balance) and every ' +
    'transaction line. All amounts and dates as strings, exactly as shown. Always call this tool exactly once.',
  strict: true,
  input_schema: {
    type: 'object' as const,
    additionalProperties: false,
    required: ['bank_name', 'account_masked', 'period_from', 'period_to', 'opening_balance', 'closing_balance', 'lines', 'issues'],
    properties: {
      bank_name: nullableString('Bank name as shown'),
      account_masked: nullableString('Account number as shown, e.g. XXXXXX1234'),
      period_from: nullableString("Statement period start as shown, e.g. '01/10/2026'"),
      period_to: nullableString("Statement period end as shown, e.g. '31/10/2026'"),
      opening_balance: nullableString("Opening balance as shown, e.g. '1,20,000.00 Cr'"),
      closing_balance: nullableString('Closing balance as shown'),
      lines: {
        type: 'array',
        description: 'Every transaction row, top to bottom',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['date', 'narration', 'ref', 'debit', 'credit', 'balance'],
          properties: {
            date: nullableString('Transaction date as shown'),
            narration: nullableString('Description / narration as shown'),
            ref: nullableString('Cheque / reference number as shown'),
            debit: nullableString('Withdrawal amount as shown, null if empty'),
            credit: nullableString('Deposit amount as shown, null if empty'),
            balance: nullableString('Running balance as shown (keep Dr/Cr)'),
          },
        },
      },
      issues: { type: 'array', items: { type: 'string' }, description: 'Short snake_case issue codes' },
    },
  },
};
