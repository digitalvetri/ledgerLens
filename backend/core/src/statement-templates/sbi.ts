import type { StatementTemplate } from './index';
import { layoutScore, parseTable, type TableSpec } from './generic';

/** SBI: Txn Date | Value Date | Description | Ref No./Cheque No. | Debit | Credit | Balance — dates "1 Nov 2026". */
export const SBI_SPEC: TableSpec = {
  header: [/^txn date$/, /^description$/, /^balance$/],
  cols: {
    date: /^txn date$/, narration: /^description$/, ref: /ref no|cheque no/,
    debit: /^debit$/, credit: /^credit$/, balance: /^balance$/,
  },
  dateFormats: ['DD MMM YYYY', 'DD-MMM-YYYY'],
};

export const sbi: StatementTemplate = {
  bank: 'sbi',
  detect: (text) =>
    layoutScore(text, [/txn date/i, /value date/i, /description/i, /ref no\.?\/cheque/i, /\bdebit\b/i, /\bcredit\b/i, /\bbalance\b/i],
      /state bank of india|\bSBIN0[A-Z0-9]{6}\b/i),
  parse: (rows, tz) => parseTable(rows, SBI_SPEC, tz),
};
