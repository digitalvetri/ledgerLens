/**
 * Book converter: a customer's own day book / bank book (Excel, CSV, or a bank's PDF statement, any column layout)
 * → the two Books import files (Ledgers, then Vouchers). Writes nothing: the files are downloaded and imported
 * through Books → Import / Backup as usual, where existing ledgers and vouchers are skipped.
 *
 * Each line becomes one voucher on the chosen bank / cash ledger: money out = Payment, money in = Receipt. The other
 * side is the line's ledger / head column if the book has one ("Rent", "Sales"…), else its party column, else the
 * narration's purpose word, else Suspense.
 */
import {
  applyMapping, detectDateFormat, findHeaderRow, readStatement, suggestMapping, type StatementLine,
} from '@ledgerlens/core';
import type { BookEntry } from '@ledgerlens/core/books-model';
import {
  buildAuditosRows, knownHead, LEDGER_COLUMNS, toCsv, VOUCHER_COLUMNS,
} from '../ui/auditos-export';

export interface ConvertOptions {
  /** The bank / cash ledger this book is for, as named in Books (e.g. "City Union Bank XX1234", "Cash"). */
  account: string;
  kind: 'bank' | 'cash';
  /**
   * What the book's Debit column means. 'out' = bank-statement style (Debit / Withdrawal = money paid out);
   * 'in' = cash-book / accounting style (Dr = money received into this account).
   */
  debitMeans: 'out' | 'in';
  tz?: string;
}

export interface ConvertResult {
  /** Which of the book's columns were used for what. */
  columns: { date: string; narration: string; party: string | null; head: string | null; debit: string | null; credit: string | null; amount: string | null; ref: string | null };
  source: 'columns' | 'pdf';
  lines: number;
  vouchers: number;
  ledgers: number;
  moneyInPaise: number;
  moneyOutPaise: number;
  from: string | null;
  to: string | null;
  skippedRows: number;
  warnings: string[];
  /** First vouchers, for the preview (VOUCHER_COLUMNS order). */
  sample: string[][];
  ledgersCsv: string;
  vouchersCsv: string;
}

export class ConvertError extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}

const SEP = '␞'; // joins party / head / narration through the column mapper, then split again
const PARTY_H = /^(party|party name|name|payee|payer|paid to|received from|customer|vendor|supplier|beneficiary|counterparty)$/;
const HEAD_H = /^(ledger|ledger name|account head|head|category|expense head|expense type|purpose|account|particulars ledger|nature)$/;
const norm = (h: string) => h.toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
const CODE = /^(to|by|onl|upi|dr|cr|neft|imps|rtgs|mmt|inb|ach|nach|ecs|pos|atm|ib|mb|txn|transa|transfer|payment|[a-z]{4}\d?|[a-z]{4}0\w+)$/i;
/**
 * The person / firm in a bank-style narration ("TO ONL UPI/DR/630639153171/A JERIL/SBIN/…" → "A JERIL"). Narrations
 * without separators are kept whole. Null when nothing name-like is left.
 */
export function partyFromNarration(n: string): string | null {
  const t = n.replace(/\s+/g, ' ').trim();
  if (!t) return null;
  if (!/[/:|-]/.test(t)) return t;
  const parts = t.split(/[/:|]+|\s-\s/).map((p) => p.trim()).filter(Boolean);
  const name = parts.find((p) => !/@|\d{4,}/.test(p) && /[a-z]{2}/i.test(p) && !p.split(' ').every((w) => CODE.test(w)));
  return name ?? null;
}

const istDay = (d: Date) => new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 10);

function kindOf(name: string, buf: Buffer): 'csv' | 'xlsx' | 'pdf' {
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  if (buf[0] === 0x50 && buf[1] === 0x4b) return 'xlsx';
  if (name.toLowerCase().endsWith('.xls')) throw new ConvertError('old_excel', 'This is an old Excel file (.xls). Open it in Excel and save it as .xlsx or .csv, then convert again.');
  return 'csv';
}

interface Line { at: Date; amountPaise: number; dir: 'in' | 'out'; party: string | null; head: string | null; narration: string; utr: string | null }

async function readColumns(buf: Buffer, kind: 'csv' | 'xlsx', o: ConvertOptions) {
  const { rows } = await readStatement(buf, kind === 'xlsx' ? 'book.xlsx' : 'book.csv');
  const headerRow = findHeaderRow(rows);
  const headers = (rows[headerRow - 1] ?? []).map((h) => h.trim());
  const map = suggestMapping(headers);
  const party = headers.find((h) => PARTY_H.test(norm(h)) && h !== map.narration) ?? null;
  const head = headers.find((h) => HEAD_H.test(norm(h)) && h !== map.narration && h !== party) ?? null;
  const has = (h: string | null | undefined) => Boolean(h && headers.includes(h));
  if (!has(map.date) || !(has(map.debit) || has(map.credit) || has(map.amount))) {
    throw new ConvertError('columns_not_found', 'Could not find the date and amount columns. Check the file has one heading row (Date, Particulars, Debit, Credit…).');
  }
  // Carry party / head / narration through the mapper as one joined cell.
  const pi = party ? headers.indexOf(party) : -1;
  const hi = head ? headers.indexOf(head) : -1;
  const ni = has(map.narration) ? headers.indexOf(map.narration) : -1;
  const JOINED = '__ll_joined__';
  const joined = rows.map((r, i) => (i === headerRow - 1 ? [...r, JOINED]
    : [...r, [pi >= 0 ? r[pi] ?? '' : '', hi >= 0 ? r[hi] ?? '' : '', ni >= 0 ? r[ni] ?? '' : ''].join(SEP)]));
  const dateCol = headers.indexOf(map.date);
  const dateFormat = detectDateFormat(rows.slice(headerRow, headerRow + 60).map((r) => (r[dateCol] ?? '').trim()).filter((v) => /\d/.test(v)));
  if (!dateFormat) throw new ConvertError('date_format', 'Could not work out the date format in this file.');
  const out = applyMapping(joined, { columnMap: { ...map, narration: JOINED }, dateFormat, headerRow, tz: o.tz });
  const lines: Line[] = out.lines.map((l) => {
    const [p, h, n] = l.narration.split(SEP).map((x) => (x ?? '').trim());
    return toLine(l, o, p || null, h || null, n ?? '');
  });
  return {
    lines,
    skipped: out.errors.length,
    columns: { date: map.date, narration: has(map.narration) ? map.narration : '', party, head, debit: has(map.debit) ? map.debit! : null, credit: has(map.credit) ? map.credit! : null, amount: has(map.amount) ? map.amount! : null, ref: has(map.ref) ? map.ref! : null },
  };
}

/** The mapper reads Debit as money out (bank style); a cash book's Dr is money in, so flip when asked. */
function toLine(l: StatementLine, o: ConvertOptions, party: string | null, head: string | null, narration: string): Line {
  // A row with both a debit and a credit is netted (never just the debit side).
  const net = l.debitPaise - l.creditPaise;
  const out = o.debitMeans === 'out' ? net > 0 : net < 0;
  return { at: l.postedAt, amountPaise: Math.abs(net), dir: out ? 'out' : 'in', party, head, narration, utr: l.extractedUtr ?? l.refNo ?? null };
}

export async function convertBook(buf: Buffer, filename: string, o: ConvertOptions): Promise<ConvertResult> {
  const account = o.account.replace(/\s+/g, ' ').trim();
  if (!account) throw new ConvertError('account_missing', 'Enter the bank or cash ledger this book is for.');
  const kind = kindOf(filename, buf);
  let lines: Line[];
  let skipped = 0;
  let source: ConvertResult['source'] = 'columns';
  let columns: ConvertResult['columns'];
  if (kind === 'pdf') {
    // A bank's own PDF statement: Debit is always money out there.
    const { parsePdfStatement } = await import('@ledgerlens/core/statement-pdf');
    const r = await parsePdfStatement(new Uint8Array(buf), { filename, tz: o.tz });
    if ('error' in r) {
      throw new ConvertError(r.error, r.error === 'needs_password' || r.error === 'wrong_password'
        ? 'This PDF is password-protected. Open it, save a copy without the password, and convert that.'
        : 'This PDF could not be read as a statement. Use the Excel / CSV of the day book or bank book.');
    }
    lines = r.lines.map((l) => toLine(l, { ...o, debitMeans: 'out' }, null, null, l.narration));
    source = 'pdf';
    columns = { date: 'Date', narration: 'Description', party: null, head: null, debit: 'Debit', credit: 'Credit', amount: null, ref: null };
  } else {
    const r = await readColumns(buf, kind, o);
    lines = r.lines;
    skipped = r.skipped;
    columns = r.columns;
  }
  lines = lines.filter((l) => l.amountPaise > 0);
  if (!lines.length) throw new ConvertError('no_lines', 'No transactions with an amount were found in this file.');

  // Into the same shape the Ledger export uses: the head column (or the narration's purpose word) names the ledger.
  const entries: BookEntry[] = lines.map((l, i) => ({
    id: `L${i + 1}`,
    shortId: `B${istDay(l.at).replace(/-/g, '')}-${i + 1}`,
    txnAt: l.at.toISOString(),
    amountPaise: l.amountPaise,
    direction: l.dir,
    partyName: l.party ?? (l.head ? null : partyFromNarration(l.narration)),
    narration: l.narration || null,
    accountId: 'acct',
    bookAccountId: 'acct',
    isCash: o.kind === 'cash',
    tally: 'unchecked',
    source: 'manual',
    groupId: null,
    utr: l.utr,
    transferId: null,
    proofs: [],
    // The head column names the ledger; else a standard word in the party / narration ("Rent paid" → Rent).
    caption: l.head ?? knownHead(l.party) ?? knownHead(l.narration),
  }));
  const rows = buildAuditosRows(entries, () => account, { paymentsAreExpenses: false });
  // The chosen account goes under the right group whatever the export guessed.
  const ledgers = rows.ledgers.map((r) => (r[0] === account ? [account, o.kind === 'cash' ? 'Cash-in-Hand' : 'Bank Accounts', ...r.slice(2)] : r));

  const warnings: string[] = [];
  if (skipped) warnings.push(`${skipped} row${skipped === 1 ? '' : 's'} could not be read (headings, totals or blank rows are normal).`);
  if (!columns.party && !columns.head && source === 'columns') warnings.push('No party or ledger column was found: each line\'s narration is used as the party. Check the Ledgers file before importing.');
  const unknown = rows.vouchers.filter((v, i) => i % 2 === 0 && /Suspense A\/c/.test(v.join(','))).length;
  if (unknown) warnings.push(`${unknown} line${unknown === 1 ? ' has' : 's have'} no party or narration and went to Suspense A/c.`);
  const days = lines.map((l) => istDay(l.at)).sort();
  return {
    columns, source,
    lines: lines.length,
    vouchers: rows.voucherCount,
    ledgers: ledgers.length,
    moneyInPaise: lines.filter((l) => l.dir === 'in').reduce((t, l) => t + l.amountPaise, 0),
    moneyOutPaise: lines.filter((l) => l.dir === 'out').reduce((t, l) => t + l.amountPaise, 0),
    from: days[0] ?? null,
    to: days[days.length - 1] ?? null,
    skippedRows: skipped,
    warnings,
    sample: rows.vouchers.slice(0, 20),
    ledgersCsv: toCsv(LEDGER_COLUMNS, ledgers),
    vouchersCsv: toCsv(VOUCHER_COLUMNS, rows.vouchers),
  };
}
