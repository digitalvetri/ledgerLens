import type { StatementTemplate } from './index';
import { layoutScore, parseTable, type TableSpec } from './generic';

/** HDFC: Date | Narration | Chq./Ref.No. | Value Dt | Withdrawal Amt. | Deposit Amt. | Closing Balance — dd/mm/yy. */
export const HDFC_SPEC: TableSpec = {
  header: [/^date$/, /^narration$/, /closing balance/],
  cols: {
    date: /^date$/, narration: /^narration$/, ref: /chq|ref/,
    debit: /withdrawal/, credit: /deposit/, balance: /closing balance/,
  },
  dateFormats: ['DD/MM/YY', 'DD/MM/YYYY'],
};

export const hdfc: StatementTemplate = {
  bank: 'hdfc',
  detect: (text) =>
    layoutScore(text, [/\bnarration\b/i, /chq\.?\s*\/?\s*ref\.?\s*no/i, /value dt/i, /withdrawal amt/i, /deposit amt/i, /closing balance/i],
      /hdfc bank|\bHDFC0[A-Z0-9]{6}\b/i),
  parse: (rows, tz) => parseTable(rows, HDFC_SPEC, tz),
};
