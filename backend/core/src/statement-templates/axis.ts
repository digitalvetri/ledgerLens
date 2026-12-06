import type { StatementTemplate } from './index';
import { layoutScore, parseTable, type TableSpec } from './generic';

/** Axis: Tran Date | CHQNO | PARTICULARS | DR | CR | BAL | SOL — dd-mm-yyyy. */
export const AXIS_SPEC: TableSpec = {
  header: [/^tran date$/, /^particulars$/, /^bal$/],
  cols: {
    date: /^tran date$/, narration: /^particulars$/, ref: /^chq ?no\.?$/,
    debit: /^dr$/, credit: /^cr$/, balance: /^bal$/,
  },
  dateFormats: ['DD-MM-YYYY', 'DD/MM/YYYY'],
};

export const axis: StatementTemplate = {
  bank: 'axis',
  detect: (text) =>
    layoutScore(text, [/tran date/i, /\bchq ?no\b/i, /\bparticulars\b/i, /\bdr\b/i, /\bcr\b/i, /\bbal\b/i, /\bsol\b/i],
      /axis bank|\bUTIB0[A-Z0-9]{6}\b/i),
  parse: (rows, tz) => parseTable(rows, AXIS_SPEC, tz),
};
