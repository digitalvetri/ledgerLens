/**
 * Generates text-layer bank statement PDFs (pdfkit) in the layouts of SBI, HDFC, ICICI, Axis and a generic bank.
 * Used by the fixture script and the seed script — never by Next.js. All amounts are integer paise.
 */
import PDFDocument from 'pdfkit';
import { DEFAULT_TZ } from './dates';

export type StatementPdfBank = 'sbi' | 'hdfc' | 'icici' | 'axis' | 'generic';

export interface StatementPdfSpec {
  bank: StatementPdfBank;
  accountNo: string;
  ifsc?: string;
  holder: string;
  /** Opening balance in paise. */
  opening: number;
  lines: { date: Date; narration: string; ref?: string; debit?: number; credit?: number }[];
  password?: string;
}

type ColKey = 'sno' | 'date' | 'vdate' | 'narr' | 'ref' | 'debit' | 'credit' | 'amount' | 'bal' | 'sol';
interface Col { key: ColKey; title: string; w: number; right?: boolean }

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n: number) => String(n).padStart(2, '0');

function ymd(d: Date): { y: number; m: number; d: number } {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: DEFAULT_TZ, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(d);
  const get = (t: string) => Number(p.find((x) => x.type === t)!.value);
  return { y: get('year'), m: get('month'), d: get('day') };
}

const LAYOUTS: Record<StatementPdfBank, {
  name: string;
  defaultIfsc: string;
  cols: Col[];
  fmtDate: (d: Date) => string;
}> = {
  sbi: {
    name: 'State Bank of India',
    defaultIfsc: 'SBIN0001234',
    cols: [
      { key: 'date', title: 'Txn Date', w: 60 },
      { key: 'vdate', title: 'Value Date', w: 60 },
      { key: 'narr', title: 'Description', w: 300 },
      { key: 'ref', title: 'Ref No./Cheque No.', w: 120 },
      { key: 'debit', title: 'Debit', w: 80, right: true },
      { key: 'credit', title: 'Credit', w: 80, right: true },
      { key: 'bal', title: 'Balance', w: 82, right: true },
    ],
    fmtDate: (d) => { const p = ymd(d); return `${p.d} ${MON[p.m - 1]} ${p.y}`; },
  },
  hdfc: {
    name: 'HDFC Bank',
    defaultIfsc: 'HDFC0001234',
    cols: [
      { key: 'date', title: 'Date', w: 50 },
      { key: 'narr', title: 'Narration', w: 320 },
      { key: 'ref', title: 'Chq./Ref.No.', w: 120 },
      { key: 'vdate', title: 'Value Dt', w: 50 },
      { key: 'debit', title: 'Withdrawal Amt.', w: 80, right: true },
      { key: 'credit', title: 'Deposit Amt.', w: 80, right: true },
      { key: 'bal', title: 'Closing Balance', w: 82, right: true },
    ],
    fmtDate: (d) => { const p = ymd(d); return `${pad(p.d)}/${pad(p.m)}/${pad(p.y % 100)}`; },
  },
  icici: {
    name: 'ICICI Bank',
    defaultIfsc: 'ICIC0001234',
    cols: [
      { key: 'sno', title: 'S No.', w: 30 },
      { key: 'vdate', title: 'Value Date', w: 60 },
      { key: 'date', title: 'Transaction Date', w: 70 },
      { key: 'ref', title: 'Cheque Number', w: 70 },
      { key: 'narr', title: 'Transaction Remarks', w: 302 },
      { key: 'debit', title: 'Withdrawal Amount (INR )', w: 85, right: true },
      { key: 'credit', title: 'Deposit Amount (INR )', w: 85, right: true },
      { key: 'bal', title: 'Balance (INR )', w: 80, right: true },
    ],
    fmtDate: (d) => { const p = ymd(d); return `${pad(p.d)}/${pad(p.m)}/${p.y}`; },
  },
  axis: {
    name: 'Axis Bank',
    defaultIfsc: 'UTIB0001234',
    cols: [
      { key: 'date', title: 'Tran Date', w: 60 },
      { key: 'ref', title: 'CHQNO', w: 60 },
      { key: 'narr', title: 'PARTICULARS', w: 380 },
      { key: 'debit', title: 'DR', w: 80, right: true },
      { key: 'credit', title: 'CR', w: 80, right: true },
      { key: 'bal', title: 'BAL', w: 82, right: true },
      { key: 'sol', title: 'SOL', w: 40, right: true },
    ],
    fmtDate: (d) => { const p = ymd(d); return `${pad(p.d)}-${pad(p.m)}-${p.y}`; },
  },
  generic: {
    name: 'Kovai Urban Co-operative Bank Ltd',
    defaultIfsc: 'KUCB0000042',
    cols: [
      { key: 'date', title: 'Date', w: 70 },
      { key: 'narr', title: 'Transaction Details', w: 440 },
      { key: 'amount', title: 'Amount', w: 130, right: true },
      { key: 'bal', title: 'Balance', w: 142, right: true },
    ],
    fmtDate: (d) => { const p = ymd(d); return `${pad(p.d)}-${MON[p.m - 1]}-${p.y}`; },
  },
};

/** 12345650 → "1,23,456.50" (Indian grouping, no symbol). */
export function formatStatementAmount(paise: number): string {
  const neg = paise < 0;
  const abs = Math.abs(paise);
  const r = String(Math.trunc(abs / 100));
  const last3 = r.slice(-3);
  const rest = r.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return `${neg ? '-' : ''}${rest ? `${rest},` : ''}${last3}.${pad(abs % 100)}`;
}

const FONT = 'Helvetica';
const SIZE = 7.5;
const LH = 11;
const MARGIN = 30;

function wrap(doc: PDFKit.PDFDocument, text: string, width: number): string[] {
  const out: string[] = [];
  let cur = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = cur ? `${cur} ${word}` : word;
    if (doc.widthOfString(next) <= width || !cur) {
      cur = next;
    } else {
      out.push(cur);
      cur = word;
    }
  }
  if (cur) out.push(cur);
  return out.length ? out : [''];
}

function collect(doc: PDFKit.PDFDocument): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
}

export async function makeStatementPdf(spec: StatementPdfSpec): Promise<Buffer> {
  const L = LAYOUTS[spec.bank];
  const doc = new PDFDocument({
    size: 'A4',
    layout: 'landscape',
    margin: MARGIN,
    info: { Title: `${L.name} statement`, Producer: 'LedgerLens', Creator: 'LedgerLens', CreationDate: new Date(Date.UTC(2026, 11, 1)) },
    ...(spec.password ? { userPassword: spec.password, ownerPassword: `${spec.password}-owner`, pdfVersion: '1.7' as const } : {}),
  });
  const done = collect(doc);
  doc.font(FONT);
  const pageH = doc.page.height;
  const ifsc = spec.ifsc ?? L.defaultIfsc;
  const first = spec.lines[0]?.date;
  const last = spec.lines[spec.lines.length - 1]?.date;
  const closing = spec.lines.reduce((b, l) => b - (l.debit ?? 0) + (l.credit ?? 0), spec.opening);

  let y = MARGIN;
  const line = (s: string, size = 9) => {
    doc.fontSize(size).text(s, MARGIN, y, { lineBreak: false });
    y += size + 5;
  };
  line(L.name, 14);
  y += 2;
  line('Statement of Account');
  line(`Account Name : ${spec.holder}`);
  line(`Account Number : ${spec.accountNo}`);
  line(`IFSC Code : ${ifsc}`);
  if (first && last) line(`Statement Period : ${L.fmtDate(first)} to ${L.fmtDate(last)}`);
  line(`Opening Balance : ${formatStatementAmount(spec.opening)}`);
  y += 6;

  doc.fontSize(SIZE);
  const drawCells = (cells: Partial<Record<ColKey, string>>) => {
    let x = MARGIN;
    for (const c of L.cols) {
      const v = cells[c.key];
      if (v) {
        const tx = c.right ? x + c.w - 3 - doc.widthOfString(v) : x + 3;
        doc.text(v, tx, y, { lineBreak: false });
      }
      x += c.w;
    }
    y += LH;
  };
  const header = () => {
    drawCells(Object.fromEntries(L.cols.map((c) => [c.key, c.title])));
    doc.moveTo(MARGIN, y - 2).lineTo(MARGIN + L.cols.reduce((s, c) => s + c.w, 0), y - 2).lineWidth(0.5).stroke();
  };
  header();

  const narrCol = L.cols.find((c) => c.key === 'narr')!;
  let bal = spec.opening;
  spec.lines.forEach((ln, i) => {
    const debit = ln.debit ?? 0;
    const credit = ln.credit ?? 0;
    bal = bal - debit + credit;
    const parts = wrap(doc, ln.narration, narrCol.w - 8);
    if (y + parts.length * LH > pageH - MARGIN - 20) {
      doc.addPage();
      doc.font(FONT).fontSize(SIZE);
      y = MARGIN;
      header();
    }
    const date = L.fmtDate(ln.date);
    const amt = debit ? `${formatStatementAmount(debit)} Dr` : `${formatStatementAmount(credit)} Cr`;
    drawCells({
      sno: String(i + 1),
      date,
      vdate: date,
      narr: parts[0],
      // Axis CHQNO / ICICI Cheque Number only carry cheque numbers; SBI/HDFC print any reference (or "-")
      ref: spec.bank === 'axis' || spec.bank === 'icici' ? (/^\d{6}$/.test(ln.ref ?? '') ? ln.ref : '') : (ln.ref ?? '-'),
      debit: debit ? formatStatementAmount(debit) : '',
      credit: credit ? formatStatementAmount(credit) : '',
      amount: amt,
      bal: formatStatementAmount(bal),
      sol: '1234',
    });
    for (const p of parts.slice(1)) drawCells({ narr: p });
  });

  y += 6;
  doc.fontSize(9).text(`Closing Balance : ${formatStatementAmount(closing)}`, MARGIN, y, { lineBreak: false });
  y += 14;
  doc.fontSize(7).text('This is a computer generated statement and does not require a signature.', MARGIN, y, { lineBreak: false });
  doc.end();
  return done;
}
