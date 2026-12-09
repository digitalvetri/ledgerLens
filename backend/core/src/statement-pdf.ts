/**
 * Text-layer bank statement PDFs → StatementLine[] (statement-intake, §6.1 step 3).
 * Node only (worker): uses the pdfjs-dist legacy build on the main thread — no worker thread, no eval.
 */
import { DEFAULT_TZ } from './dates';
import type { StatementLine } from './statement';
import { checkRunningBalance, type BalanceCheck } from './statement-balance';
import { amountCell, generic, parseDateCell } from './statement-templates/generic';
import { TEMPLATES, type StatementTemplate } from './statement-templates/index';

export class PdfPasswordError extends Error {
  constructor(public reason: 'needs_password' | 'wrong_password') {
    super(reason === 'needs_password' ? 'PDF is password protected' : 'wrong PDF password');
    this.name = 'PdfPasswordError';
  }
}

type PdfJs = typeof import('pdfjs-dist/legacy/build/pdf.mjs');
let pdfjsP: Promise<PdfJs> | null = null;

/**
 * pdfjs v6 in Node: registering the worker module on `globalThis.pdfjsWorker` makes PDFWorker use its
 * WorkerMessageHandler in-process ("fake worker"), so no worker thread / workerSrc file lookup is needed.
 */
function loadPdfJs(): Promise<PdfJs> {
  pdfjsP ??= (async () => {
    const g = globalThis as { pdfjsWorker?: unknown };
    if (!g.pdfjsWorker) {
      const workerPath: string = 'pdfjs-dist/legacy/build/pdf.worker.mjs';
      g.pdfjsWorker = await import(/* @vite-ignore */ workerPath);
    }
    return import('pdfjs-dist/legacy/build/pdf.mjs');
  })();
  return pdfjsP;
}

interface Item { s: string; x0: number; x1: number; y: number; h: number }
interface Cell { s: string; x0: number; x1: number }

const Y_TOL = 2;
/** "—" / "–" / "-" printed in an empty money column: never glue it to the amount in the next column. */
const isDash = (t: string) => /^\s*[—–‐-]\s*$/.test(t);
/** Page footers / notes that must not be read as a continuation of the last transaction's narration. */
const FOOTER = /page\s*\d+\s*(of|\/)\s*\d+|^\s*note\b|fictional|computer[- ]generated|system[- ]generated|does not require (a )?signature|end of statement|this is an? (auto|electronic)/i;

function itemsToRows(items: Item[]): Cell[][] {
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x0 - b.x0);
  const groups: Item[][] = [];
  let gy = Number.NaN;
  for (const it of sorted) {
    if (groups.length && Math.abs(it.y - gy) <= Y_TOL) groups[groups.length - 1]!.push(it);
    else {
      groups.push([it]);
      gy = it.y;
    }
  }
  return groups.map((g) => {
    g.sort((a, b) => a.x0 - b.x0);
    const cells: Cell[] = [];
    let last: (Cell & { h: number }) | null = null;
    for (const it of g) {
      const gap = last ? it.x0 - last.x1 : Infinity;
      const thr = Math.max(2, 0.6 * Math.max(it.h, last?.h ?? 0));
      if (last && gap < thr && !isDash(it.s) && !isDash(last.s)) {
        last.s += gap > 0.15 * it.h && !last.s.endsWith(' ') && !it.s.startsWith(' ') ? ` ${it.s}` : it.s;
        last.x1 = Math.max(last.x1, it.x1);
      } else {
        last = { s: it.s, x0: it.x0, x1: it.x1, h: it.h };
        cells.push(last);
      }
    }
    return cells.map((c) => ({ s: c.s.replace(/\s+/g, ' ').trim(), x0: c.x0, x1: c.x1 }));
  });
}

const isTableHeader = (cells: Cell[]) => {
  const c = cells.map((x) => x.s.toLowerCase());
  return c.length >= 3 && c.some((x) => /\bdate\b|\bdt\b/.test(x)) && c.some((x) => /balance|\bbal\b|withdrawal|debit|\bdr\b|amount/.test(x));
};

/** Column zones from header cell extents: boundaries halfway between neighbouring header cells. */
function zonesOf(header: Cell[]): { lo: number; hi: number }[] {
  return header.map((c, i) => ({
    lo: i === 0 ? -Infinity : (header[i - 1]!.x1 + c.x0) / 2,
    hi: i === header.length - 1 ? Infinity : (c.x1 + header[i + 1]!.x0) / 2,
  }));
}

const AMOUNT_CELL = /^\(?-?[₹]?\s*[\d,]+\.\d{2}\)?(?:\s*(?:dr|cr))?$/i;
const MONEY_COL = /debit|credit|withdraw|deposit|amount|balance|\bdr\b|\bcr\b/i;

function alignRow(cells: Cell[], zones: { lo: number; hi: number }[], header: Cell[]): string[] {
  const placed: Cell[][] = zones.map(() => []);
  for (const c of cells) {
    let best = 0, bestOv = -Infinity;
    zones.forEach((z, i) => {
      const ov = Math.min(c.x1, z.hi) - Math.max(c.x0, z.lo);
      if (ov > bestOv) {
        bestOv = ov;
        best = i;
      }
    });
    placed[best]!.push(c);
  }
  // Two amounts in one money column ("750.00 71,880.00"): a short right-aligned amount drifted past its heading into
  // the next column. Give the left one(s) back to the nearest empty money column on the left.
  const isMoney = (i: number) => MONEY_COL.test(header[i]?.s ?? '');
  placed.forEach((list, i) => {
    if (!isMoney(i)) return;
    const amounts = list.filter((c) => AMOUNT_CELL.test(c.s)).sort((a, b) => a.x0 - b.x0);
    while (amounts.length > 1) {
      let j = i - 1;
      while (j >= 0 && isMoney(j) && placed[j]!.some((c) => AMOUNT_CELL.test(c.s))) j--;
      if (j < 0 || !isMoney(j)) break;
      const moved = amounts.shift()!;
      placed[i] = placed[i]!.filter((c) => c !== moved);
      placed[j]!.push(moved);
    }
  });
  return placed.map((list) => list.map((c) => c.s).join(' '));
}

/**
 * Rebuilds table rows from positioned text: items within ~2pt vertically form a row, cells are items sorted by x
 * (items closer than ~0.6em merge). Rows after a detected table header are aligned to the header's columns, so
 * an empty Debit/Credit cell stays an empty string at its index.
 */
export async function pdfTextRows(
  buf: Uint8Array,
  password?: string | null,
): Promise<{ rows: string[][]; text: string; pages: number; hasText: boolean }> {
  const pdfjs = await loadPdfJs();
  const task = pdfjs.getDocument({
    data: new Uint8Array(buf), // pdfjs detaches the buffer it is given
    password: password ?? undefined,
    // pdfjs v6 removed `isEvalSupported` (it no longer compiles fonts with eval/Function), so there is nothing to disable
    useSystemFonts: false,
    verbosity: 0,
  });
  let doc: Awaited<typeof task.promise>;
  try {
    doc = await task.promise;
  } catch (e) {
    await task.destroy().catch(() => {});
    const err = e as { name?: string; code?: number };
    if (err?.name === 'PasswordException') {
      throw new PdfPasswordError(err.code === 2 || password ? 'wrong_password' : 'needs_password');
    }
    throw e;
  }
  try {
    const rows: string[][] = [];
    const textLines: string[] = [];
    let hasText = false;
    let zones: { lo: number; hi: number }[] | null = null;
    let header: Cell[] = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const tc = await page.getTextContent();
      const items: Item[] = [];
      for (const it of tc.items) {
        if (!('str' in it) || !it.str.trim()) continue;
        const t = it.transform as number[];
        const h = it.height || Math.abs(t[3] ?? 0) || 8;
        items.push({ s: it.str, x0: t[4]!, x1: t[4]! + it.width, y: t[5]!, h });
      }
      if (items.length) hasText = true;
      page.cleanup();
      const pageRows = itemsToRows(items);
      // Later pages often repeat the bank's preamble above their own table header: skip it.
      const headerAt = p > 1 && zones ? pageRows.findIndex(isTableHeader) : -1;
      let footer = false; // everything below a page footer/note on this page is footer too (wrapped lines)
      for (const [i, cells] of pageRows.entries()) {
        textLines.push(cells.map((c) => c.s).join('  '));
        if (i < headerAt) continue;
        if (zones && (footer || FOOTER.test(cells.map((c) => c.s).join(' ')))) {
          footer = true;
          continue;
        }
        if (isTableHeader(cells)) {
          zones = zonesOf(cells);
          header = cells;
          rows.push(cells.map((c) => c.s));
        } else if (zones) rows.push(alignRow(cells, zones, header).map((v) => (isDash(v) ? '' : v.replace(/^[—–‐]\s+/, ''))));
        else rows.push(cells.map((c) => c.s));
      }
    }
    return { rows: joinNarrationAbove(rows), text: textLines.join('\n'), pages: doc.numPages, hasText };
  } finally {
    await task.destroy();
  }
}

const NARR_HEAD = /narration|description|particulars|remarks|details/i;
const MONEY_HEAD = /debit|credit|withdrawal|deposit|amount|balance|\bdr\b|\bcr\b/i;
const DATE_CELL = /^\d{1,2}[/\-. ](?:\d{1,2}|[A-Za-z]{3,9})[/\-. ]\d{2,4}$/;

/**
 * Some banks (City Union Bank's mPassbook) print a transaction's description a little ABOVE its date / amount line,
 * so it comes out as its own text-only row and would be read as the tail of the previous transaction. A run of
 * text-only rows directly followed by a dated row whose description cell is empty belongs to that dated row.
 */
export function joinNarrationAbove(rows: string[][]): string[][] {
  const out: string[][] = [];
  let cols: { date: number; narr: number; money: number[]; ref: number } | null = null;
  let pending: string[][] = [];
  const flush = () => { out.push(...pending); pending = []; };
  for (const row of rows) {
    const lower = row.map((c) => c.toLowerCase());
    if (isTableHeader(row.map((s) => ({ s, x0: 0, x1: 0 })))) {
      flush();
      const date = lower.findIndex((c) => /\bdate\b|\bdt\b/.test(c));
      const narr = lower.findIndex((c) => NARR_HEAD.test(c));
      const ref = lower.findIndex((c) => /cheque|chq|ref/.test(c));
      cols = date >= 0 && narr >= 0 ? { date, narr, ref, money: lower.flatMap((c, i) => (MONEY_HEAD.test(c) && i !== date ? [i] : [])) } : null;
      out.push(row);
      continue;
    }
    if (!cols || row.length <= Math.max(cols.date, cols.narr)) { flush(); out.push(row); continue; }
    // A long description runs on into the cheque / ref column ("/SBIN/SAMITHAKRI/U::00032"): give it back.
    if (cols.ref >= 0 && cols.ref !== cols.narr && /[/:@]|\s/.test(row[cols.ref] ?? '')) {
      row[cols.narr] = [row[cols.narr], row[cols.ref]].filter((x) => (x ?? '').trim()).join(row[cols.ref]!.startsWith('/') ? '' : ' ');
      row[cols.ref] = '';
    }
    const dated = DATE_CELL.test((row[cols.date] ?? '').trim());
    const hasMoney = cols.money.some((i) => /\d/.test(row[i] ?? ''));
    const textOnly = !dated && !hasMoney && Boolean((row[cols.narr] ?? '').trim());
    if (textOnly) { pending.push(row); continue; }
    if (dated && pending.length && !(row[cols.narr] ?? '').trim()) {
      const merged = row.map((cell, i) => [...pending.map((p) => p[i] ?? ''), cell].filter((x) => x.trim()).join(' '));
      pending = [];
      out.push(merged);
      continue;
    }
    flush();
    out.push(row);
  }
  flush();
  return out;
}

const DATE_LED = /^\s*(?:\d{1,5}\.?\s+)?\d{1,2}[/\-. ](?:\d{1,2}|[A-Za-z]{3,9})[/\-. ]\d{2,4}\b.*\d\.\d{2}/;

const bankTemplates = () => TEMPLATES.filter((t) => t.bank !== 'generic');

/** Statement vs. anything else (invoice, receipt). ≥ 0.6 means statement. */
export function scoreStatementText(text: string): { score: number; bank: StatementTemplate['bank'] | null } {
  let best: { bank: StatementTemplate['bank']; s: number } | null = null;
  for (const t of bankTemplates()) {
    const s = t.detect(text);
    if (!best || s > best.s) best = { bank: t.bank, s };
  }
  let score = 0;
  if (/statement of account|account statement|bank statement|statement of transactions/i.test(text)) score += 0.25;
  if (/opening balance|balance b\/?f|brought forward/i.test(text)) score += 0.15;
  if (/closing balance|balance c\/?f/i.test(text)) score += 0.1;
  if (/\bifsc\b/i.test(text)) score += 0.1;
  if (/account\s*(no\.?|number)|a\/c\s*no/i.test(text)) score += 0.1;
  const heads = [/withdrawal/i, /deposit/i, /\bdebit\b/i, /\bcredit\b/i, /\bbalance\b|\bbal\b/i, /narration|particulars|description|remarks/i, /value d(ate|t)/i, /(txn|tran|transaction) date/i, /chq|cheque/i];
  score += Math.min(0.3, heads.filter((re) => re.test(text)).length * 0.06);
  const lines = text.split('\n');
  const isDated = (l: string) => DATE_LED.test(l);
  const dated = lines.filter(isDated).length;
  score += dated >= 3 ? 0.2 : dated * 0.05;
  if (best && best.s >= 0.6) score += 0.15;

  // invoice markers — looked for outside transaction rows, since narrations quote invoices and POs
  const other = lines.filter((l) => !isDated(l)).join('\n');
  if (/tax invoice|invoice\s*(no|number|#|date)|bill of supply|proforma invoice|delivery challan/i.test(other)) score -= 0.4;
  if (/\bhsn\b|\bsac\b/i.test(other)) score -= 0.2;
  if (/\b(cgst|sgst|igst|utgst)\b/i.test(other)) score -= 0.15;
  if (/\bqty\b|quantity|taxable value|bill to|ship to|place of supply|amount in words|e-way bill/i.test(other)) score -= 0.15;
  if (/\bgstin\b/i.test(other)) score -= 0.1;

  score = Math.round(Math.max(0, Math.min(1, score)) * 100) / 100;
  const bank = score < 0.6 ? null : best && best.s >= 0.6 ? best.bank : 'generic';
  return { score, bank };
}

const masked = (s: string) => {
  const d = s.replace(/\D/g, '');
  return d.length >= 4 ? d.slice(-4) : null;
};

/** Last 4 digits of the statement's own account (header text, else the file name). */
export function detectAccountLast4(text: string, filename?: string | null): string | null {
  const labelled = /(?:a\/c|account|acct)\.?\s*(?:no\.?|number|num|#)?\s*[:-]?\s*([Xx*\d][Xx*\d -]{2,24}\d)(?![\dA-Za-z])/i.exec(text);
  if (labelled) {
    const r = masked(labelled[1]!);
    if (r) return r;
  }
  const mask = /[Xx*]{2,}[ -]?(\d{4})(?!\d)/.exec(text);
  if (mask) return mask[1]!;
  if (filename) {
    const base = filename.replace(/\.[a-z0-9]+$/i, '');
    const fm = /[Xx*]{2,}(\d{4})(?!\d)/.exec(base) ??
      /(?:a\/?c|acc|acct|account)[\s_.-]*(?:no)?[\s_.-]*\d*?(\d{4})(?!\d)/i.exec(base) ??
      /(?<!\d)\d{5,14}(\d{4})(?!\d)/.exec(base);
    if (fm) return fm[1]!;
  }
  return null;
}

const BANK_NAMES: [RegExp, string][] = [
  [/\bSBI\b/, 'SBI'],
  [/state bank of india/i, 'SBI'],
  [/hdfc bank/i, 'HDFC Bank'],
  [/icici bank/i, 'ICICI Bank'],
  [/axis bank/i, 'Axis Bank'],
  [/city union bank/i, 'City Union Bank'],
  [/kotak mahindra bank|kotak bank/i, 'Kotak Bank'],
  [/canara bank/i, 'Canara Bank'],
  [/indian overseas bank/i, 'Indian Overseas Bank'],
  [/\bindian bank\b/i, 'Indian Bank'],
  [/punjab national bank/i, 'Punjab National Bank'],
  [/bank of baroda/i, 'Bank of Baroda'],
  [/bank of india/i, 'Bank of India'],
  [/union bank of india/i, 'Union Bank of India'],
  [/karur vysya bank/i, 'Karur Vysya Bank'],
  [/tamilnad mercantile bank/i, 'Tamilnad Mercantile Bank'],
  [/federal bank/i, 'Federal Bank'],
  [/idbi bank/i, 'IDBI Bank'],
  [/yes bank/i, 'Yes Bank'],
  [/indusind bank/i, 'IndusInd Bank'],
  [/idfc first bank/i, 'IDFC First Bank'],
  [/central bank of india/i, 'Central Bank of India'],
  [/south indian bank/i, 'South Indian Bank'],
  [/equitas small finance bank/i, 'Equitas Bank'],
  [/au small finance bank/i, 'AU Bank'],
];
const IFSC_PREFIX: Record<string, string> = {
  SBIN: 'SBI', HDFC: 'HDFC Bank', ICIC: 'ICICI Bank', UTIB: 'Axis Bank', CIUB: 'City Union Bank', KKBK: 'Kotak Bank', CNRB: 'Canara Bank',
  IOBA: 'Indian Overseas Bank', IDIB: 'Indian Bank', PUNB: 'Punjab National Bank', BARB: 'Bank of Baroda', BKID: 'Bank of India',
  UBIN: 'Union Bank of India', KVBL: 'Karur Vysya Bank', TMBL: 'Tamilnad Mercantile Bank', FDRL: 'Federal Bank', IBKL: 'IDBI Bank',
  YESB: 'Yes Bank', INDB: 'IndusInd Bank', IDFB: 'IDFC First Bank', CBIN: 'Central Bank of India', SIBL: 'South Indian Bank',
  ESFB: 'Equitas Bank', AUBL: 'AU Bank',
};

/**
 * Bank of the statement itself, from the preamble only (text above the transaction table, ≤ 1500 chars) —
 * narrations name counterparties' banks and IFSCs, so the table body is never searched.
 */
export function detectBankName(text: string): string | null {
  const all = text.split('\n');
  const tableAt = all.findIndex((l) => /\bdate\b|\bdt\b/i.test(l) && /balance|\bbal\b|withdrawal|debit|amount/i.test(l) && !/:/.test(l));
  const head = (tableAt >= 0 ? all.slice(0, tableAt) : all.slice(0, 15)).join('\n').slice(0, 1500);
  let hit: { i: number; name: string } | null = null;
  for (const [re, name] of BANK_NAMES) {
    const m = re.exec(head);
    if (m && (!hit || m.index < hit.i)) hit = { i: m.index, name };
  }
  if (hit) return hit.name;
  const ifsc = /ifsc(?:\s*code)?\s*[:-]?\s*([A-Z]{4})0[A-Z0-9]{6}/i.exec(head) ?? /\b([A-Z]{4})0[A-Z0-9]{6}\b/.exec(head);
  return ifsc ? (IFSC_PREFIX[ifsc[1]!.toUpperCase()] ?? null) : null;
}

export interface PdfStatementResult {
  bank: string | null;
  accountLast4: string | null;
  lines: StatementLine[];
  opening: number | null;
  closing: number | null;
  periodFrom: Date | null;
  periodTo: Date | null;
  template: string;
  balance: BalanceCheck;
}

export type PdfStatementError = {
  error: 'needs_password' | 'wrong_password' | 'no_text' | 'not_statement' | 'balance_mismatch';
  row?: number;
};

const DATE_TOKEN = /\b(\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}|\d{1,2}[ -][A-Za-z]{3,9}[ -]\d{2,4}|\d{4}-\d{2}-\d{2})\b/g;

function periodFromText(text: string, tz: string): { from: Date; to: Date } | null {
  for (const line of text.split('\n')) {
    if (!/period|from\b.*\bto\b/i.test(line)) continue;
    const ds = [...line.matchAll(DATE_TOKEN)].map((m) => parseDateCell(m[1]!, tz)).filter((d): d is Date => !!d);
    if (ds.length >= 2) return { from: ds[0]!, to: ds[1]! };
  }
  return null;
}

function openingFromText(text: string): number | null {
  const m = /(?:opening balance|balance b\/?f|brought forward)\s*[:-]?\s*(?:₹|rs\.?|inr)?\s*(\(?-?\d[\d,]*\.\d{2}\)?(?:\s*(?:dr|cr)\b)?)/i.exec(text);
  if (!m) return null;
  const a = amountCell(m[1]!);
  return a ? (a.negative || a.drcr === 'dr' ? -a.paise : a.paise) : null;
}

export async function parsePdfStatement(
  buf: Uint8Array,
  opts: { password?: string | null; filename?: string | null; tz?: string } = {},
): Promise<PdfStatementResult | PdfStatementError> {
  const tz = opts.tz ?? DEFAULT_TZ;
  let extracted: Awaited<ReturnType<typeof pdfTextRows>>;
  try {
    extracted = await pdfTextRows(buf, opts.password);
  } catch (e) {
    if (e instanceof PdfPasswordError) return { error: e.reason };
    throw e;
  }
  const { rows, text, hasText } = extracted;
  if (!hasText || !text.trim()) return { error: 'no_text' };
  const scored = scoreStatementText(text);
  if (scored.score < 0.6) return { error: 'not_statement' };

  let template: StatementTemplate = generic;
  let lines: StatementLine[] = [];
  const ranked = bankTemplates()
    .map((t) => ({ t, s: t.detect(text) }))
    .filter((x) => x.s >= 0.6)
    .sort((a, b) => b.s - a.s);
  for (const { t } of ranked) {
    lines = t.parse(rows, tz);
    if (lines.length) {
      template = t;
      break;
    }
  }
  if (!lines.length) {
    template = generic;
    lines = generic.parse(rows, tz);
  }
  if (!lines.length) return { error: 'not_statement' };

  const opening = openingFromText(text);
  const balance = checkRunningBalance(lines, opening);
  if (!balance.ok) return { error: 'balance_mismatch', row: balance.badRow ?? undefined };

  const period = periodFromText(text, tz);
  const times = lines.map((l) => l.postedAt.getTime());
  return {
    bank: detectBankName(text),
    accountLast4: detectAccountLast4(text, opts.filename),
    lines,
    opening: balance.opening,
    closing: balance.closing,
    periodFrom: period?.from ?? new Date(Math.min(...times)),
    periodTo: period?.to ?? new Date(Math.max(...times)),
    template: template.bank,
    balance,
  };
}
