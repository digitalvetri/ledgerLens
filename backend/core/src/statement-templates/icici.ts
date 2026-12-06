import type { StatementTemplate } from './index';
import { layoutScore, parseTable, type TableSpec } from './generic';

/**
 * ICICI: S No. | Value Date | Transaction Date | Cheque Number | Transaction Remarks | Withdrawal Amount (INR ) |
 * Deposit Amount (INR ) | Balance (INR ) — dd/mm/yyyy.
 */
export const ICICI_SPEC: TableSpec = {
  header: [/^transaction date$/, /transaction remarks/, /^balance/],
  cols: {
    date: /^transaction date$/, narration: /transaction remarks/, ref: /cheque number/,
    debit: /withdrawal/, credit: /deposit/, balance: /^balance/,
  },
  dateFormats: ['DD/MM/YYYY', 'DD-MM-YYYY'],
};

export const icici: StatementTemplate = {
  bank: 'icici',
  detect: (text) =>
    layoutScore(text, [/s\s?no\./i, /transaction date/i, /cheque number/i, /transaction remarks/i, /withdrawal amount/i, /deposit amount/i, /balance\s*\(inr/i],
      /icici bank|\bICIC0[A-Z0-9]{6}\b/i),
  parse: (rows, tz) => parseTable(rows, ICICI_SPEC, tz),
};
