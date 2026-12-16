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
const FOOTER = /page\s*\d+\s*(of|\/)\s*\d+|^\s*note\b|fictional|computer[- ]generated|system[- ]generated|does not require (a )?signature|end of statement|^statement summary|this is an? (auto|electronic)|^\W*closing balance includes|contents of this statement|^\W*registered office|^\W*state account branch|^(m\/s\.? )?[a-z .&]*\bbank (limited|ltd)\.?$|toll[- ]free|customer care/i;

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

/** Is this PDF locked, and does this password open it? Only opens the file; reads no page. */
export async function pdfOpens(buf: Uint8Array, password?: string | null): Promise<boolean> {
  const pdfjs = await loadPdfJs();
  const task = pdfjs.getDocument({ data: new Uint8Array(buf), password: password ?? undefined, useSystemFonts: false, verbosity: 0 });
  try {
    await task.promise;
    return true;
  } catch (e) {
    if ((e as { name?: string })?.name === 'PasswordException') return false;
    throw e;
  } finally {
    await task.destroy().catch(() => {});
  }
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
    /** where each row's description starts (its x), beside `rows`: tells a cut word from a new one (joinCutWords) */
    const starts: (number | null)[] = [];
    /** page 1's text above its table, digits left out: a later page that repeats it without the table header skips it */
    const preamble = new Set<string>();
    const plain = (cells: Cell[]) => cells.map((c) => c.s).join(' ').replace(/\d+/g, '#').toLowerCase();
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
      let preambleEnd = -1;
      if (p > 1 && zones && headerAt < 0) {
        const firstDated = pageRows.findIndex((cells) => DATE_START.test(cells[0]?.s ?? ''));
        pageRows.slice(0, firstDated < 0 ? pageRows.length : firstDated).forEach((cells, i) => { if (preamble.has(plain(cells))) preambleEnd = i; });
      }
      let footer = false; // everything below a page footer/note on this page is footer too (wrapped lines)
      for (const [i, cells] of pageRows.entries()) {
        textLines.push(cells.map((c) => c.s).join('  '));
        if (i < headerAt || i <= preambleEnd) continue;
        if (p === 1 && !zones && !isTableHeader(cells)) preamble.add(plain(cells));
        if (zones && (footer || FOOTER.test(cells.map((c) => c.s).join(' ')))) {
          footer = true;
          continue;
        }
        if (isTableHeader(cells)) {
          zones = zonesOf(cells);
          header = cells;
          rows.push(cells.map((c) => c.s));
          starts.push(null);
        } else if (zones) {
          rows.push(alignRow(cells, zones, header).map((v) => (isDash(v) ? '' : v.replace(/^[—–‐]\s+/, ''))));
          starts.push((DATE_START.test(cells[0]?.s ?? '') ? cells[1] : cells[0])?.x0 ?? null);
        } else {
          rows.push(cells.map((c) => c.s));
          starts.push(null);
        }
      }
    }
    return { rows: joinNarrationAbove(joinCutWords(rows, starts)), text: textLines.join('\n'), pages: doc.numPages, hasText };
  } finally {
    await task.destroy();
  }
}

const DATE_START = /^\d{1,2}[/\-. ](?:\d{1,2}|[A-Za-z]{3,9})[/\-. ]\d{2,4}\b/;
const STUCK = /^(\d{1,2}[/\-. ](?:\d{1,2}|[A-Za-z]{3,9})[/\-. ]\d{2,4})\s+(?!(?:am|pm|ist)\b)([A-Za-z].*)$/i;

/**
 * Some banks (HDFC) cut a long description after a fixed number of characters, in the middle of a word: "NEFT
 * DR-YESB0000036-CAPNERO PRIVATE LIMI" / "TED-NETBANK…". Where the next line starts says what was cut: at the column's
 * left edge the word goes on; a space further in, a new word starts; hanging to the left, the line only wrapped. Used
 * only when the statement's own lines prove it (nearly all cut lines have the same full length); any other bank's
 * ordinary word wrapping is left as it is.
 */
export function joinCutWords(rows: string[][], starts: (number | null)[]): string[][] {
  const at = rows.findIndex((row) => isTableHeader(row.map((s) => ({ s, x0: 0, x1: 0 }))));
  if (at < 0) return rows;
  const head = rows[at]!.map((c) => c.toLowerCase());
  const date = head.findIndex((c) => /\bdate\b|\bdt\b/.test(c)), narr = head.findIndex((c) => NARR_HEAD.test(c)), ref = head.findIndex((c) => /cheque|chq|ref/.test(c));
  if (date < 0 || narr < 0) return rows;
  const text = (v: string | undefined) => (v ?? '').trim();
  interface Rec { i: number; first: string; dateCell: string; more: { s: string; x: number | null; ref: string }[] }
  const recs: Rec[] = [];
  const used = new Set<number>();
  for (let i = at + 1; i < rows.length; i++) {
    const row = rows[i]!;
    if (row.length !== head.length) continue;
    const d = text(row[date]), stuck = STUCK.exec(d);
    if (DATE_CELL.test(d) || stuck) {
      recs.push({ i, dateCell: stuck ? stuck[1]! : d, first: [stuck?.[2] ?? '', text(row[narr])].filter(Boolean).join(' '), more: [] });
      continue;
    }
    const last = recs.at(-1);
    const others = row.some((c, j) => j !== date && j !== narr && j !== ref && text(c));
    const s = [d, text(row[narr])].filter(Boolean).join(' '), refPart = ref >= 0 && ref !== narr ? text(row[ref]) : '';
    if (!last || others || (!s && !refPart) || !last.first) continue;
    last.more.push({ s, x: starts[i] ?? null, ref: refPart });
    used.add(i);
  }
  const xs = new Map<number, number>();
  for (const q of recs) { const x = starts[q.i]; if (x != null) xs.set(Math.round(x), (xs.get(Math.round(x)) ?? 0) + 1); }
  const left = [...xs].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (left == null) return rows;
  type Break = { line: string; lead: string };
  const parts = (q: Rec): { breaks: Break[]; tail: string } => {
    const breaks: Break[] = [];
    let cur = q.first;
    for (const m of q.more) {
      if (!m.s) continue;
      if (m.x != null && m.x < left - 1.5) cur += ` ${m.s}`;
      else { breaks.push({ line: cur, lead: m.x != null && m.x > left + 1.2 ? ' ' : '' }); cur = m.s; }
    }
    return { breaks, tail: cur };
  };
  const all = recs.flatMap((q) => parts(q).breaks.map((b) => b.line.length));
  const full = Math.max(0, ...all);
  if (all.length < 4 || full < 20 || all.filter((n) => n >= full - 1).length / all.length < 0.85) return rows;
  const out = rows.map((row) => [...row]);
  for (const q of recs) {
    const { breaks, tail } = parts(q);
    let s = '';
    for (const b of breaks) s += b.line + (b.line.length === full ? b.lead : ' ');
    out[q.i]![date] = q.dateCell;
    out[q.i]![narr] = s + tail;
    if (ref >= 0 && ref !== narr) out[q.i]![ref] = [text(out[q.i]![ref]), ...q.more.map((m) => m.ref)].join('');
  }
  return out.filter((_, i) => !used.has(i));
}

/** A piece of printed text and where it starts / ends across the page. */
export type TextCell = Cell;

/** The printed rows of each page (cells left to right), for readers that need the layout. [] for a page with no text. */
export async function pdfPageRows(buf: Uint8Array): Promise<TextCell[][][]> {
  const pdfjs = await loadPdfJs();
  const task = pdfjs.getDocument({ data: new Uint8Array(buf), useSystemFonts: false, verbosity: 0 });
  try {
    const doc = await task.promise;
    const out: TextCell[][][] = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const tc = await page.getTextContent();
      const items: Item[] = [];
      for (const it of tc.items) {
        if (!('str' in it) || !it.str.trim()) continue;
        const t = it.transform as number[];
        items.push({ s: it.str, x0: t[4]!, x1: t[4]! + it.width, y: t[5]!, h: it.height || Math.abs(t[3] ?? 0) || 8 });
      }
      page.cleanup();
      out.push(itemsToRows(items));
    }
    return out;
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
    // A short first line of the description ("NEFT", "M") prints close to the date and is read into its column: give
    // it back, so the row keeps its date and the payment is not lost.
    const stuck = /^(\d{1,2}[/\-. ](?:\d{1,2}|[A-Za-z]{3,9})[/\-. ]\d{2,4})\s+([A-Za-z].*)$/.exec((row[cols.date] ?? '').trim());
    if (stuck && !/^(am|pm|ist)\b/i.test(stuck[2]!)) {
      row[cols.date] = stuck[1]!;
      row[cols.narr] = [stuck[2]!, row[cols.narr] ?? ''].filter((x) => x.trim()).join(' ');
    } else if (/^[A-Za-z]/.test((row[cols.date] ?? '').trim()) && !(row[cols.narr] ?? '').trim() && !cols.money.some((i) => /\d/.test(row[i] ?? ''))) {
      row[cols.narr] = row[cols.date]!.trim();
      row[cols.date] = '';
    }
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
