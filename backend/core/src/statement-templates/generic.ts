/**
 * Shared table engine for the bank templates plus the generic statement heuristic:
 * a row that starts with a date and carries 1–3 amounts is a transaction; the last amount is the balance when there
 * are ≥ 2; direction comes from the balance delta when possible, else Dr/Cr markers, column hints and narration hints.
 * Rows without a date and without amounts continue the previous line's narration.
 */
import { DEFAULT_TZ, STATEMENT_DATE_FORMATS, parseStatementDate } from '../dates';
import { parseInrToPaise } from '../money';
import type { StatementLine } from '../statement';
import { extractUtrFromNarration } from '../utr';
import type { StatementTemplate } from './index';

export const normCell = (s: string | undefined | null) => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();

/** Footer/summary/page rows that never continue a narration. */
const IGNORE_ROW =
  /^(page\s*(no\.?\s*)?\d+|opening balance|closing balance|balance b\/?f|balance c\/?f|brought forward|carried forward|statement (of|summary|period)|account summary|this is a computer|computer generated|\*+\s*end|end of statement|total\b|grand total|dr count|cr count|generated on|please note|for any|registered office|unless the constituent)/i;

/** "1,250.00", "1,250.00 Dr", "(500.00)", "-", "" → paise ≥ 0 + sign hints. null when not an amount. */
export function amountCell(v: string | null | undefined): { paise: number; negative: boolean; drcr: 'dr' | 'cr' | null } | null {
  let s = String(v ?? '').trim();
  if (!s || /^-+$/.test(s)) return { paise: 0, negative: false, drcr: null };
  let drcr: 'dr' | 'cr' | null = null;
  const suf = /\s*\(?\b(dr|cr)\b\.?\)?$/i.exec(s);
  if (suf) {
    drcr = suf[1]!.toLowerCase() as 'dr' | 'cr';
    s = s.slice(0, suf.index).trim();
  }
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  const p = parseInrToPaise(s);
  if (p == null) return null;
  if (p < 0) negative = true;
  return { paise: Math.abs(p), negative, drcr };
}

/** Strict: looks like a printed money amount with paise, e.g. "12,500.00", "500.00 Cr", "(17.70)". */
const STRICT_AMOUNT = /^\(?[-+]?(?:₹\s?|rs\.?\s?|inr\s?)?\d[\d,]*\.\d{2}\)?(?:\s*\(?(?:dr|cr)\.?\)?)?$/i;
export const isAmount = (s: string | undefined | null) => STRICT_AMOUNT.test(String(s ?? '').trim());

const signedBalance = (a: { paise: number; negative: boolean; drcr: 'dr' | 'cr' | null } | null) =>
  a ? (a.negative || a.drcr === 'dr' ? -a.paise : a.paise) : null;

const ANY_FORMATS = STATEMENT_DATE_FORMATS.filter((f) => f !== 'MM/DD/YYYY');

/** Statement date cell in any day-first format (preferred formats tried first) → 00:00 local. */
export function parseDateCell(s: string | null | undefined, tz = DEFAULT_TZ, preferred: readonly string[] = []): Date | null {
  const v = String(s ?? '').trim();
  if (!v || !/\d/.test(v) || v.length > 30) return null;
  for (const f of [...preferred, ...ANY_FORMATS]) {
    const d = parseStatementDate(v, f, tz);
    if (d) return d;
  }
  return null;
}

/** Opening balance from a row like "Opening Balance : 12,000.00" (or "Balance B/F"). */
export function openingFromRows(rows: string[][]): number | null {
  for (const r of rows) {
    const joined = r.filter(Boolean).join(' ');
    if (!/opening balance|balance b\/?f|brought forward/i.test(joined)) continue;
    const m = /(\(?[-+]?\d[\d,]*\.\d{2}\)?(?:\s*(?:dr|cr)\b)?)(?!.*\d\.\d{2})/i.exec(joined);
    if (m) return signedBalance(amountCell(m[1]!));
  }
  return null;
}

function newLine(postedAt: Date, narration: string, refNo: string | null, debit: number, credit: number, bal: number | null): StatementLine {
  return { postedAt, narration, refNo, extractedUtr: null, debitPaise: debit, creditPaise: credit, balancePaise: bal };
}

function finish(lines: StatementLine[]): StatementLine[] {
  for (const l of lines) {
    l.narration = l.narration.replace(/\s+/g, ' ').trim();
    l.extractedUtr = extractUtrFromNarration(l.narration);
  }
  return lines;
}

export interface TableSpec {
  /** All of these must match some header cell (normalized) for a row to be the header. */
  header: RegExp[];
  cols: { date: RegExp; narration: RegExp; ref?: RegExp; debit: RegExp; credit: RegExp; balance: RegExp };
  dateFormats: string[];
}

export const isHeaderRow = (row: string[], header: RegExp[]) => {
  const cells = row.map(normCell);
  return header.every((re) => cells.some((c) => re.test(c)));
};

/** Header-driven parser shared by the bank templates. Expects rows aligned to the header columns (see pdfTextRows). */
export function parseTable(rows: string[][], spec: TableSpec, tz = DEFAULT_TZ): StatementLine[] {
  const h = rows.findIndex((r) => isHeaderRow(r, spec.header));
  if (h < 0) return [];
  const head = rows[h]!.map(normCell);
  const col = (re?: RegExp) => (re ? head.findIndex((c) => re.test(c)) : -1);
  const ix = {
    date: col(spec.cols.date), narr: col(spec.cols.narration), ref: col(spec.cols.ref),
    debit: col(spec.cols.debit), credit: col(spec.cols.credit), bal: col(spec.cols.balance),
  };
  if (ix.date < 0 || ix.narr < 0 || (ix.debit < 0 && ix.credit < 0)) return [];
  const at = (r: string[], i: number) => (i >= 0 ? (r[i] ?? '').trim() : '');

  const lines: StatementLine[] = [];
  let cur: StatementLine | null = null;
  for (let i = h + 1; i < rows.length; i++) {
    const r = rows[i]!;
    if (r.every((c) => !c?.trim())) continue;
    if (isHeaderRow(r, spec.header)) continue; // repeated page header
    const postedAt = parseDateCell(at(r, ix.date), tz, spec.dateFormats);
    const joined = r.filter((c) => c?.trim()).join(' ');
    if (!postedAt) {
      const hasAmount = [ix.debit, ix.credit, ix.bal].some((j) => isAmount(at(r, j)));
      if (cur && !hasAmount && !IGNORE_ROW.test(joined)) {
        const extra = at(r, ix.narr) || r.filter((c, j) => c?.trim() && j !== ix.ref).join(' ');
        cur.narration += ` ${extra}`;
        const refExtra = at(r, ix.ref);
        if (refExtra && cur.refNo) cur.refNo += refExtra;
      } else {
        cur = null;
      }
      continue;
    }
    const d = amountCell(at(r, ix.debit));
    const c = amountCell(at(r, ix.credit));
    if (!d || !c || (d.paise === 0 && c.paise === 0)) {
      cur = null;
      continue;
    }
    const ref = at(r, ix.ref);
    cur = newLine(postedAt, at(r, ix.narr), ref && !/^-+$/.test(ref) ? ref : null, d.paise, c.paise, signedBalance(amountCell(at(r, ix.bal))));
    lines.push(cur);
  }
  return finish(lines);
}

const CREDIT_HINT = /(^|[\s/:-])(cr|credit|credited|by|deposit|int\.?\s?pd|interest|refund|reversal)([\s/:.-]|$)/i;

/** The generic heuristic (no header knowledge required; header hints are used when present). */
export function parseGeneric(rows: string[][], tz = DEFAULT_TZ): StatementLine[] {
  const hIdx = rows.findIndex((r) => {
    const c = r.map(normCell);
    return c.filter(Boolean).length >= 3 && c.some((x) => /\bdate\b|\bdt\b/.test(x)) && c.some((x) => /balance|\bbal\b|amount|debit|withdrawal|\bdr\b/.test(x));
  });
  const head = hIdx >= 0 ? rows[hIdx]!.map(normCell) : [];
  const debitCol = head.findIndex((c) => /withdrawal|debit|^dr\b/.test(c));
  const creditCol = head.findIndex((c) => /deposit|credit|^cr\b/.test(c));
  const refCol = head.findIndex((c) => /\bref\b|chq|cheque/.test(c));

  let prevBal = openingFromRows(rows);
  const lines: StatementLine[] = [];
  let cur: StatementLine | null = null;
  for (let i = hIdx + 1; i < rows.length; i++) {
    const r = rows[i]!;
    const cells = r.map((c, j) => ({ v: (c ?? '').trim(), j })).filter((c) => c.v);
    if (!cells.length) continue;
    if (i !== hIdx && hIdx >= 0 && rows[i]!.map(normCell).join('|') === head.join('|')) continue;
    const joined = cells.map((c) => c.v).join(' ');

    // date at line start (optionally after a serial number)
    let k = 0;
    let postedAt = parseDateCell(cells[0]!.v, tz);
    if (!postedAt && /^\d{1,5}\.?$/.test(cells[0]!.v) && cells[1]) {
      postedAt = parseDateCell(cells[1].v, tz);
      k = 1;
    }
    const rest = cells.slice(k + 1);
    const amounts = rest.filter((c) => isAmount(c.v));
    if (!postedAt) {
      if (cur && !amounts.length && !IGNORE_ROW.test(joined)) cur.narration += ` ${joined}`;
      else cur = null;
      continue;
    }
    if (amounts.length < 1 || amounts.length > 3) {
      cur = null;
      continue;
    }
    const text = rest.filter((c) => !isAmount(c.v) && !parseDateCell(c.v, tz));
    const refCell = refCol >= 0 ? text.find((c) => c.j === refCol) : undefined;
    const narration = text.filter((c) => c !== refCell).map((c) => c.v).join(' ');
    const refNo = refCell && !/^-+$/.test(refCell.v) ? refCell.v : null;

    const a = amounts.map((c) => ({ ...amountCell(c.v)!, j: c.j }));
    let debit = 0, credit = 0, bal: number | null;
    if (a.length === 3) {
      debit = a[0]!.paise;
      credit = a[1]!.paise;
      bal = signedBalance(a[2]!);
    } else {
      const amt = a[0]!;
      bal = a.length === 2 ? signedBalance(a[1]!) : null;
      let isCredit: boolean | null = null;
      if (bal != null && prevBal != null) {
        if (bal - prevBal === amt.paise) isCredit = true;
        else if (prevBal - bal === amt.paise) isCredit = false;
      }
      if (isCredit == null && amt.drcr) isCredit = amt.drcr === 'cr';
      if (isCredit == null && amt.negative) isCredit = false;
      if (isCredit == null && amt.j === debitCol) isCredit = false;
      if (isCredit == null && amt.j === creditCol) isCredit = true;
      if (isCredit == null) isCredit = CREDIT_HINT.test(narration);
      if (isCredit) credit = amt.paise;
      else debit = amt.paise;
    }
    if (debit === 0 && credit === 0) {
      cur = null;
      continue;
    }
    prevBal = bal ?? (prevBal != null ? prevBal - debit + credit : null);
    cur = newLine(postedAt, narration, refNo, debit, credit, bal);
    lines.push(cur);
  }
  return finish(lines);
}

const DATE_LED = /^\s*(?:\d{1,5}\.?\s+)?\d{1,2}[/\-. ](?:\d{1,2}|[A-Za-z]{3,9})[/\-. ]\d{2,4}\b.*\d\.\d{2}/gm;

export const generic: StatementTemplate = {
  bank: 'generic',
  detect(text) {
    const n = text.match(DATE_LED)?.length ?? 0;
    const hasBal = /balance|\bbal\b/i.test(text);
    return Math.min(0.5, (n >= 3 ? 0.3 : n * 0.1) + (hasBal ? 0.2 : 0));
  },
  parse: (rows, tz) => parseGeneric(rows, tz),
};

/** Header-coverage score for a bank layout plus bank identity markers. */
export function layoutScore(text: string, headerTokens: RegExp[], bankMarker: RegExp): number {
  const found = headerTokens.filter((re) => re.test(text)).length;
  return Math.min(1, (found / headerTokens.length) * 0.7 + (bankMarker.test(text) ? 0.3 : 0));
}
