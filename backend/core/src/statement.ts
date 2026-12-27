import { parse as parseCsv } from 'csv-parse/sync';
import ExcelJS from 'exceljs';
import { createHash } from 'node:crypto';
import { parseStatementDate, DEFAULT_TZ } from './dates';
import { extractUtrFromNarration } from './utr';

/** Structurally identical to `ColumnMap` in backend/db/src/schema.ts (core must not import db). */
export interface ColumnMap {
  date: string;
  narration: string;
  ref?: string | null;
  debit?: string | null;
  credit?: string | null;
  amount?: string | null;
  drcr?: string | null;
  balance?: string | null;
}

export interface StatementLine {
  postedAt: Date;
  narration: string;
  refNo: string | null;
  extractedUtr: string | null;
  debitPaise: number;
  creditPaise: number;
  balancePaise: number | null;
}

export const MAX_STATEMENT_BYTES = 20 * 1024 * 1024;

const pad = (n: number) => String(n).padStart(2, '0');

function cellToString(v: ExcelJS.CellValue): string {
  if (v == null) return '';
  if (v instanceof Date) return `${pad(v.getUTCDate())}/${pad(v.getUTCMonth() + 1)}/${v.getUTCFullYear()}`;
  // A formula's figure ("47217.88792", "77477.79999999999") as money: rounded to the paisa. A small one may be a rate.
  if (typeof v === 'number' && !Number.isInteger(v) && (Math.abs(v) >= 1000 || Math.abs(v - Math.round(v * 100) / 100) < 1e-6)) return String(Math.round(v * 100) / 100);
  if (typeof v === 'object') {
    if ('richText' in v) return v.richText.map((r) => r.text).join('');
    if ('result' in v) return cellToString(v.result as ExcelJS.CellValue);
    if ('text' in v) return String(v.text);
    if ('error' in v) return '';
    return '';
  }
  return String(v);
}

/** CSV or XLSX → every worksheet as rows of trimmed string cells (a CSV is one sheet named after the file). Dates come
 *  out as DD/MM/YYYY, as in readStatement. */
export async function readSheets(buf: Buffer, filename: string): Promise<{ name: string; rows: string[][] }[]> {
  if (buf.length > MAX_STATEMENT_BYTES) throw new Error('file exceeds 10 MB');
  const lower = filename.toLowerCase();
  const isZip = buf[0] === 0x50 && buf[1] === 0x4b;
  if (lower.endsWith('.xlsx') || isZip) {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as ArrayBuffer);
    return wb.worksheets.map((ws) => {
      const rows: string[][] = [];
      ws.eachRow({ includeEmpty: false }, (row) => {
        const cells: string[] = [];
        for (let c = 1; c <= row.cellCount; c++) cells.push(cellToString(row.getCell(c).value).trim());
        rows.push(cells);
      });
      return { name: ws.name, rows };
    });
  }
  const { rows } = await readStatement(buf, lower.endsWith('.csv') || lower.endsWith('.txt') ? filename : `${filename}.csv`);
  return [{ name: filename.replace(/\.[a-z0-9]+$/i, ''), rows }];
}

/** CSV or XLSX → rows of trimmed string cells (first worksheet). */
export async function readStatement(buf: Buffer, filename: string): Promise<{ rows: string[][] }> {
  if (buf.length > MAX_STATEMENT_BYTES) throw new Error('statement exceeds 10 MB');
  const lower = filename.toLowerCase();
  if (lower.endsWith('.xlsx')) {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as ArrayBuffer);
    const ws = wb.worksheets[0];
    if (!ws) return { rows: [] };
    const rows: string[][] = [];
    ws.eachRow({ includeEmpty: false }, (row) => {
      const cells: string[] = [];
      for (let c = 1; c <= row.cellCount; c++) cells.push(cellToString(row.getCell(c).value).trim());
      rows.push(cells);
    });
    return { rows };
  }
  if (lower.endsWith('.csv') || lower.endsWith('.txt')) {
    const rows = parseCsv(buf, { relax_column_count: true, skip_empty_lines: true, bom: true, relax_quotes: true }) as string[][];
    return { rows: rows.map((r) => r.map((c) => String(c ?? '').trim())) };
  }
  throw new Error('unsupported statement format (CSV or XLSX)');
}

const norm = (h: string) => h.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const DATE_H = /^(txn |transaction |value |tran )?date$|^date$|^txn date$|^tran date$|^transaction date$|^posting date$/;
const NARR_H = /narration|description|particulars|remarks|details|transaction remarks/;

/** 1-based index of the header row (statements often start with a preamble). */
export function findHeaderRow(rows: string[][]): number {
  for (let i = 0; i < Math.min(rows.length, 40); i++) {
    const r = rows[i]!.map(norm);
    if (r.filter(Boolean).length >= 3 && r.some((c) => c.includes('date')) && r.some((c) => NARR_H.test(c))) return i + 1;
  }
  return 1;
}

/**
 * Does this sheet look like a bank statement? A header row (within the first 40 rows) with a date column, a
 * narration / description column and money columns the way banks print them: debit + credit (withdrawal / deposit),
 * or a running balance with an amount. A creditors list, sales register or clarifications sheet does not pass.
 */
export function looksLikeBankStatement(rows: string[][]): boolean {
  for (let i = 0; i < Math.min(rows.length, 40); i++) {
    const r = rows[i]!.map(norm).filter(Boolean);
    if (r.length < 3) continue;
    const date = r.some((c) => c.includes('date'));
    const narr = r.some((c) => NARR_H.test(c));
    const debit = r.some((c) => /withdrawal|debit|^dr$|paid out/.test(c) && !/credit/.test(c));
    const credit = r.some((c) => /deposit|credit|^cr$|paid in/.test(c) && !/debit/.test(c));
    const balance = r.some((c) => /balance|^bal$/.test(c));
    const amount = r.some((c) => /amount|amt/.test(c));
    if (date && narr && ((debit && credit) || (balance && (debit || credit || amount)))) return true;
  }
  return false;
}

export function headerFingerprint(headers: string[]): string {
  const key = headers.map(norm).filter(Boolean).join('|');
  return createHash('sha256').update(key).digest('hex').slice(0, 16);
}

export function suggestMapping(headers: string[]): ColumnMap {
  const find = (re: RegExp, exclude?: RegExp) =>
    headers.find((h) => re.test(norm(h)) && !(exclude && exclude.test(norm(h)))) ?? null;
  const date =
    headers.find((h) => DATE_H.test(norm(h)) && !/value/.test(norm(h))) ?? find(/date/, /value/) ?? find(/date/) ?? headers[0] ?? '';
  const narration = find(NARR_H) ?? headers[1] ?? '';
  const debit = find(/withdrawal|debit|^dr$|paid out|^withdrawals?( amt)?/, /credit/);
  const credit = find(/deposit|credit|^cr$|paid in/, /debit/);
  const amount = debit || credit ? null : find(/amount|amt/);
  const drcr = amount ? find(/^(dr cr|cr dr|dr|cr|type|debit credit)$|dr ?\/? ?cr/) : null;
  return {
    date,
    narration,
    ref: find(/ref|chq|cheque|utr/),
    debit,
    credit,
    amount,
    drcr,
    balance: find(/balance|^bal$/),
  };
}

/** Statement amount cell → paise (≥ 0) plus a sign hint. "1,250.00", "1250 Dr", "(500)", "-", "" → 0. */
export function parseAmountCell(v: string | null | undefined): { paise: number; negative: boolean; drcr: 'dr' | 'cr' | null } | null {
  let s = String(v ?? '').trim();
  if (!s || s === '-' || s === '--') return { paise: 0, negative: false, drcr: null };
  let drcr: 'dr' | 'cr' | null = null;
  const suf = /\s*\b(dr|cr)\.?$/i.exec(s);
  if (suf) {
    drcr = suf[1]!.toLowerCase() as 'dr' | 'cr';
    s = s.slice(0, suf.index).trim();
  }
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  s = s.replace(/₹|inr|rs\.?/gi, '').replace(/[,\s]/g, '');
  if (s.startsWith('-')) {
    negative = true;
    s = s.slice(1);
  } else if (s.startsWith('+')) s = s.slice(1);
  const m = /^(\d+)(?:\.(\d{1,2})\d*)?$/.exec(s);
  if (!m) return null;
  const paise = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0') || '0');
  return Number.isSafeInteger(paise) ? { paise, negative, drcr } : null;
}

export function applyMapping(
  rows: string[][],
  opts: { columnMap: ColumnMap; dateFormat: string; headerRow: number; tz?: string },
): { lines: StatementLine[]; errors: { row: number; reason: string }[] } {
  const tz = opts.tz ?? DEFAULT_TZ;
  const headers = rows[opts.headerRow - 1] ?? [];
  const idx = (name: string | null | undefined) => (name ? headers.findIndex((h) => h === name) : -1);
  const cm = opts.columnMap;
  const col = {
    date: idx(cm.date), narration: idx(cm.narration), ref: idx(cm.ref), debit: idx(cm.debit), credit: idx(cm.credit),
    amount: idx(cm.amount), drcr: idx(cm.drcr), balance: idx(cm.balance),
  };
  const lines: StatementLine[] = [];
  const errors: { row: number; reason: string }[] = [];
  if (col.date < 0 || col.narration < 0) {
    errors.push({ row: opts.headerRow, reason: 'date or narration column not found in header row' });
    return { lines, errors };
  }
  if (col.amount < 0 && col.debit < 0 && col.credit < 0) {
    errors.push({ row: opts.headerRow, reason: 'no debit/credit or amount column mapped' });
    return { lines, errors };
  }
  const at = (r: string[], i: number) => (i >= 0 ? (r[i] ?? '').trim() : '');

  for (let i = opts.headerRow; i < rows.length; i++) {
    const r = rows[i]!;
    const rowNo = i + 1;
    if (r.every((c) => !c?.trim())) continue;
    const dateCell = at(r, col.date);
    const postedAt = parseStatementDate(dateCell, opts.dateFormat, tz);
    if (!postedAt) {
      // footers/opening-balance rows without a date are skipped silently; anything with a date-ish cell is reported
      if (dateCell && /\d/.test(dateCell)) errors.push({ row: rowNo, reason: `unparseable date "${dateCell}"` });
      continue;
    }
    let debit = 0, credit = 0;
    if (col.amount >= 0) {
      const a = parseAmountCell(at(r, col.amount));
      if (!a) {
        errors.push({ row: rowNo, reason: `unparseable amount "${at(r, col.amount)}"` });
        continue;
      }
      const ind = at(r, col.drcr).toLowerCase();
      const isDebit = a.drcr === 'dr' || /^(dr|d|debit|withdrawal)/.test(ind) || (a.drcr == null && !ind && a.negative);
      if (isDebit) debit = a.paise;
      else credit = a.paise;
    } else {
      const d = parseAmountCell(at(r, col.debit));
      const c = parseAmountCell(at(r, col.credit));
      if (!d || !c) {
        errors.push({ row: rowNo, reason: 'unparseable debit/credit amount' });
        continue;
      }
      debit = d.paise;
      credit = c.paise;
    }
    if (debit === 0 && credit === 0) {
      errors.push({ row: rowNo, reason: 'row has no amount' });
      continue;
    }
    const bal = col.balance >= 0 ? parseAmountCell(at(r, col.balance)) : null;
    const narration = at(r, col.narration);
    const ref = at(r, col.ref) || null;
    lines.push({
      postedAt,
      narration,
      refNo: ref,
      extractedUtr: extractUtrFromNarration(narration),
      debitPaise: debit,
      creditPaise: credit,
      balancePaise: bal ? (bal.negative || bal.drcr === 'dr' ? -bal.paise : bal.paise) : null,
    });
  }
  return { lines, errors };
}
