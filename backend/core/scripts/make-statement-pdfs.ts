/**
 * Regenerates the text-layer statement PDF fixtures in backend/core/fixtures/statements/pdf/.
 *   pnpm exec tsx backend/core/scripts/make-statement-pdfs.ts
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import { wallClockToDate } from '../src/dates';
import { makeStatementPdf, type StatementPdfSpec } from '../src/statement-pdf-make';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'statements', 'pdf');
const d = (day: number) => wallClockToDate('Asia/Kolkata', 2026, 11, day);
const rs = (rupees: number) => Math.round(rupees * 100);

/** 13 lines, Nov 2026: UPI (12-digit UTRs), NEFT, IMPS, POS, cheque, charges + GST, interest; line 4 wraps. */
const FIXTURE_LINES: StatementPdfSpec['lines'] = [
  { date: d(2), narration: 'UPI/DR/330112345678/KUMAR YARNS/ICIC/kumaryarns@okicici/Payment', ref: 'UPI-330112345678', debit: rs(12500) },
  { date: d(3), narration: 'NEFT-N307263012345678-RAVI TEXTILES PVT LTD-INV 2231', ref: 'N307263012345678', credit: rs(45000) },
  { date: d(4), narration: 'POS 412345XXXXXX1234 RELIANCE SMART COIMBATORE', debit: rs(2340.5) },
  {
    date: d(5),
    narration:
      'UPI/CR/330298765432/SRI MURUGAN TRADERS/HDFC/murugantraders@okhdfcbank/Advance against purchase order 77 for November supplies of cotton yarn and polyester blends',
    ref: 'UPI-330298765432',
    credit: rs(18000),
  },
  { date: d(7), narration: 'IMPS/P2A/330345678901/LAKSHMI ENTERPRISES/Rent Nov', ref: 'IMPS-330345678901', debit: rs(25000) },
  { date: d(9), narration: 'CHQ DEP 000123 CANARA BANK GANDHIPURAM', ref: '000123', credit: rs(30000) },
  { date: d(11), narration: 'UPI/DR/330456789012/TNPDCL/tnebbill@sbi/Electricity bill', ref: 'UPI-330456789012', debit: rs(4567.89) },
  { date: d(14), narration: 'ATM WDL ATM CASH 1234 RS PURAM COIMBATORE', debit: rs(5000) },
  { date: d(18), narration: 'UPI/CR/330567890123/ANNAI TEX/YESB/annaitex@ybl/INV 2240', ref: 'UPI-330567890123', credit: rs(7250) },
  { date: d(21), narration: 'CHRG: ATM ANNUAL FEE CARD 1234', debit: rs(200) },
  { date: d(21), narration: 'GST ON CHARGES @18%', debit: rs(36) },
  { date: d(25), narration: 'SMS CHARGES QTR SEP-26', debit: rs(17.7) },
  { date: d(30), narration: 'INT.PD:01-11-2026 TO 30-11-2026', credit: rs(112) },
];

const BASE = { holder: 'KOVAI TEXTILE TRADERS', opening: rs(52345.6), lines: FIXTURE_LINES };

async function makeInvoicePdf(): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A4', margin: 40, info: { Title: 'Tax Invoice', CreationDate: new Date(Date.UTC(2026, 11, 1)) } });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((r) => doc.on('end', () => r(Buffer.concat(chunks))));
  let y = 40;
  const t = (s: string, x = 40, size = 9) => doc.fontSize(size).text(s, x, y, { lineBreak: false });
  t('SRI MURUGAN TRADERS', 40, 14); y += 20;
  t('12, Oppanakara Street, Coimbatore 641001 · GSTIN: 33ABCDE1234F1Z5'); y += 14;
  t('TAX INVOICE', 40, 12); y += 18;
  t('Invoice No: SMT/2026-27/0412'); t('Invoice Date: 05/11/2026', 330); y += 14;
  t('Bill To: KOVAI TEXTILE TRADERS, GSTIN: 33PQRSX6789K1Z2'); y += 14;
  t('Place of Supply: Tamil Nadu (33)'); y += 22;
  const cols = [40, 70, 270, 330, 380, 450];
  const row = (cells: string[]) => { cells.forEach((c, i) => t(c, cols[i])); y += 13; };
  row(['S.No', 'Description of Goods', 'HSN', 'Qty', 'Rate', 'Taxable Value']);
  row(['1', 'Cotton yarn 40s combed', '5205', '100 kg', '245.00', '24,500.00']);
  row(['2', 'Polyester blend 2/30s', '5509', '40 kg', '180.00', '7,200.00']);
  row(['3', 'Freight charges', '9965', '1', '1,200.00', '1,200.00']);
  y += 8;
  row(['', '', '', '', 'CGST 2.5%', '822.50']);
  row(['', '', '', '', 'SGST 2.5%', '822.50']);
  row(['', '', '', '', 'Total', '34,545.00']);
  y += 8;
  t('Amount in words: Rupees Thirty Four Thousand Five Hundred Forty Five Only'); y += 14;
  t('Bank: HDFC Bank · A/c No 50200012345678 · IFSC HDFC0001234 · Payment due 05/12/2026');
  doc.end();
  return done;
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  const files: [string, Promise<Buffer>][] = [
    ['sbi.pdf', makeStatementPdf({ ...BASE, bank: 'sbi', accountNo: 'XXXXXXX4417', ifsc: 'SBIN0000881' })],
    ['hdfc.pdf', makeStatementPdf({ ...BASE, bank: 'hdfc', accountNo: 'XXXXXXXXXX2290', ifsc: 'HDFC0000375' })],
    ['icici.pdf', makeStatementPdf({ ...BASE, bank: 'icici', accountNo: 'XXXXXXXX6081', ifsc: 'ICIC0000123' })],
    ['axis.pdf', makeStatementPdf({ ...BASE, bank: 'axis', accountNo: 'XXXXXXXXXXX5532', ifsc: 'UTIB0000064' })],
    ['generic.pdf', makeStatementPdf({ ...BASE, bank: 'generic', accountNo: 'XXXXXX7719', ifsc: 'KUCB0000042' })],
    ['axis-locked.pdf', makeStatementPdf({ ...BASE, bank: 'axis', accountNo: 'XXXXXXXXXXX5532', ifsc: 'UTIB0000064', password: 'kovai123' })],
    ['invoice.pdf', makeInvoicePdf()],
  ];
  for (const [name, p] of files) {
    const buf = await p;
    writeFileSync(join(OUT, name), buf);
    console.log(`${name.padEnd(16)} ${buf.length} bytes`);
  }
}

await main();
