/**
 * A CSV / Excel bank statement read without a person mapping its columns, when it is safe: the header row is found,
 * the date, narration, money and BALANCE columns are recognised, every row parses, and the running balance adds up
 * from the opening to the last row. The balance check is what makes it safe: a wrongly guessed column cannot add up.
 * Anything less → null, and a person maps the columns as before. Pure: no I/O.
 */
import { detectDateFormat } from './dates';
import { applyMapping, findHeaderRow, suggestMapping, type ColumnMap, type StatementLine } from './statement';
import { checkRunningBalance } from './statement-balance';

const nrm = (h: string) => h.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const AMOUNT = /(?:rs\.?|inr|₹)?\s*(-?[\d,]+(?:\.\d{1,2})?)\s*(dr|cr)?\b/i;

/**
 * The opening balance a statement prints ("Opening Balance : 342000.00", "Opening Bal. 1,25,000.00 Cr"), in paise; a
 * "Dr" balance (overdraft) is negative. Looked for in the rows above the header and in rows without a date below it.
 */
export function printedOpeningPaise(rows: string[][]): number | null {
  for (const r of rows) {
    const cells = r.map((c) => String(c ?? '').trim());
    const at = cells.findIndex((c) => /opening\s*bal/i.test(c));
    if (at < 0) continue;
    // "Opening Balance : 342000.00" in one cell, or the amount in a later cell of the same row
    const rest = [cells[at]!.replace(/^.*?opening\s*bal(?:ance|\.)?\s*[:-]?/i, ''), ...cells.slice(at + 1)];
    for (const t of rest) {
      const m = AMOUNT.exec(t);
      if (!m || !/\d/.test(m[1]!)) continue;
      const paise = Math.round(Number(m[1]!.replace(/,/g, '')) * 100);
      if (!Number.isFinite(paise)) continue;
      return (m[2] ?? '').toLowerCase() === 'dr' ? -Math.abs(paise) : paise;
    }
  }
  return null;
}

export interface AutoStatement {
  lines: StatementLine[];
  opening: number;
  closing: number | null;
  headerRow: number;
  columnMap: ColumnMap;
  dateFormat: string;
}

/** Oldest first (statements may list newest first); the file order is kept within a day. */
export function chronological(lines: StatementLine[]): StatementLine[] {
  if (lines.length < 2) return lines;
  return lines[0]!.postedAt.getTime() > lines[lines.length - 1]!.postedAt.getTime() ? [...lines].reverse() : lines;
}

export function autoReadStatement(rows: string[][], tz?: string): AutoStatement | null {
  const headerRow = findHeaderRow(rows);
  const headers = (rows[headerRow - 1] ?? []).map((h) => String(h ?? '').trim());
  const hs = headers.map(nrm);
  // findHeaderRow falls back to row 1: only trust a row that really reads as a header.
  if (!hs.some((h) => h.includes('date')) || !hs.some((h) => /narration|description|particulars|remarks|details/.test(h))) return null;
  const columnMap = suggestMapping(headers);
  if (!columnMap.balance || !(columnMap.amount || (columnMap.debit && columnMap.credit))) return null;
  const dateCol = headers.indexOf(columnMap.date);
  const dateFormat = detectDateFormat(rows.slice(headerRow).map((r) => r[dateCol] ?? '').filter((v) => /\d/.test(v)));
  if (!dateFormat) return null;
  const { lines: raw, errors } = applyMapping(rows, { columnMap, dateFormat, headerRow, tz });
  if (errors.length || !raw.length) return null;
  const lines = chronological(raw);
  if (lines.some((l) => l.balancePaise == null)) return null;
  const printed = printedOpeningPaise(rows);
  const bc = checkRunningBalance(lines, printed);
  if (!bc.ok || bc.opening == null) return null;
  return { lines, opening: bc.opening, closing: bc.closing, headerRow, columnMap, dateFormat };
}
