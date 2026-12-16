import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import { describe, expect, it } from 'vitest';
import { formatIstDate } from './dates';
import {
  detectAccountLast4,
  detectBankName,
  parsePdfStatement,
  joinNarrationAbove,
  pdfTextRows,
  scoreStatementText,
  type PdfStatementResult,
} from './statement-pdf';
import { makeStatementPdf } from './statement-pdf-make';
import { TEMPLATES } from './statement-templates/index';

const DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'statements', 'pdf');
const fixture = (name: string) => new Uint8Array(readFileSync(join(DIR, name)));

async function parsed(name: string, password?: string): Promise<PdfStatementResult> {
  const r = await parsePdfStatement(fixture(name), { password, filename: name });
  if ('error' in r) throw new Error(`${name}: ${r.error} ${r.row ?? ''}`);
  return r;
}

// All fixtures share the same 13 lines (see scripts/make-statement-pdfs.ts): opening ₹52,345.60, closing ₹1,03,045.51.
const EXPECT = { count: 13, opening: 5_234_560, closing: 10_304_551 };

describe.each([
  ['sbi.pdf', 'sbi', 'SBI', '4417'],
  ['hdfc.pdf', 'hdfc', 'HDFC Bank', '2290'],
  ['icici.pdf', 'icici', 'ICICI Bank', '6081'],
  ['axis.pdf', 'axis', 'Axis Bank', '5532'],
  ['generic.pdf', 'generic', null, '7719'],
])('%s', (file, template, bank, last4) => {
  it('parses every line with amounts, balances, dates and UTRs', async () => {
    const r = await parsed(file);
    expect(r.template).toBe(template);
    expect(r.bank).toBe(bank);
    expect(r.accountLast4).toBe(last4);
    expect(r.lines).toHaveLength(EXPECT.count);
    expect(r.opening).toBe(EXPECT.opening);
    expect(r.closing).toBe(EXPECT.closing);
    expect(r.balance).toEqual({ ok: true, badRow: null, opening: EXPECT.opening, closing: EXPECT.closing });

    const first = r.lines[0]!;
    expect(first).toMatchObject({ debitPaise: 1_250_000, creditPaise: 0, balancePaise: 3_984_560, extractedUtr: '330112345678' });
    expect(formatIstDate(first.postedAt)).toBe('02 Nov 2026');
    const last = r.lines.at(-1)!;
    expect(last).toMatchObject({ debitPaise: 0, creditPaise: 11_200, balancePaise: EXPECT.closing, extractedUtr: null });
    expect(last.narration).toBe('INT.PD:01-11-2026 TO 30-11-2026');
    expect(formatIstDate(last.postedAt)).toBe('30 Nov 2026');

    // POS with paise, bank charges, IMPS (no UTR from non-UPI narrations)
    expect(r.lines[2]).toMatchObject({ debitPaise: 234_050, narration: 'POS 412345XXXXXX1234 RELIANCE SMART COIMBATORE' });
    expect(r.lines.slice(9, 12).map((l) => l.debitPaise)).toEqual([20_000, 3_600, 1_770]);
    expect(r.lines[4]!.extractedUtr).toBeNull();
    expect(formatIstDate(r.periodFrom!)).toBe('02 Nov 2026');
    expect(formatIstDate(r.periodTo!)).toBe('30 Nov 2026');
  });

  it('joins a wrapped narration onto its line', async () => {
    const r = await parsed(file);
    const l = r.lines[3]!;
    expect(l.narration).toBe(
      'UPI/CR/330298765432/SRI MURUGAN TRADERS/HDFC/murugantraders@okhdfcbank/Advance against purchase order 77 for November supplies of cotton yarn and polyester blends',
    );
    expect(l).toMatchObject({ creditPaise: 1_800_000, debitPaise: 0, balancePaise: 10_050_510, extractedUtr: '330298765432' });
    expect(r.lines[4]!.narration).toMatch(/^IMPS\/P2A/); // the continuation did not leak into the next line
  });
});

describe('templates', () => {
  it('carry the reference column where the layout has one', async () => {
    expect((await parsed('sbi.pdf')).lines[0]!.refNo).toBe('UPI-330112345678');
    expect((await parsed('hdfc.pdf')).lines[2]!.refNo).toBeNull(); // "-"
    expect((await parsed('axis.pdf')).lines[5]!.refNo).toBe('000123');
    expect((await parsed('icici.pdf')).lines[5]!.refNo).toBe('000123');
  });

  it('each bank template recognises its own layout best', async () => {
    for (const bank of ['sbi', 'hdfc', 'icici', 'axis'] as const) {
      const { text } = await pdfTextRows(fixture(`${bank}.pdf`));
      const scores = TEMPLATES.map((t) => ({ bank: t.bank, s: t.detect(text) })).sort((a, b) => b.s - a.s);
      expect(scores[0]!.bank).toBe(bank);
      expect(scores[0]!.s).toBeGreaterThanOrEqual(0.9);
      expect(scores[1]!.s).toBeLessThan(0.6);
    }
  });

  it('pdfTextRows aligns rows to the header so empty Debit/Credit cells keep their position', async () => {
    const { rows, pages, hasText } = await pdfTextRows(fixture('hdfc.pdf'));
    expect(pages).toBe(1);
    expect(hasText).toBe(true);
    const h = rows.findIndex((r) => r[0] === 'Date');
    expect(rows[h]).toEqual(['Date', 'Narration', 'Chq./Ref.No.', 'Value Dt', 'Withdrawal Amt.', 'Deposit Amt.', 'Closing Balance']);
    expect(rows[h + 2]).toEqual(['03/11/26', 'NEFT-N307263012345678-RAVI TEXTILES PVT LTD-INV 2231', 'N307263012345678', '03/11/26', '', '45,000.00', '84,845.60']);
  });
});

describe('generic heuristic', () => {
  const generic = TEMPLATES.find((t) => t.bank === 'generic')!;

  it('uses the balance delta, Dr/Cr markers and continuation rows (no header needed)', () => {
    const lines = generic.parse([
      ['Opening Balance', '10,000.00'],
      ['01/11/2026', 'UPI/330112345678/ravi@okaxis', '500.00', '9,500.00'],
      ['02/11/2026', 'NEFT FROM KUMAR', '2,000.00', '11,500.00'],
      ['for invoice 77'],
      ['03/11/2026', 'CASH DEPOSIT', '1,000.00 Cr'],
      ['04/11/2026', 'ATM WDL', '300.00 Dr'],
      ['05/11/2026', 'TRANSFER', '0.00', '250.00', '11,950.00'],
      ['Page 1 of 1'],
    ]);
    expect(lines.map((l) => [l.debitPaise, l.creditPaise, l.balancePaise])).toEqual([
      [50_000, 0, 950_000],
      [0, 200_000, 1_150_000],
      [0, 100_000, null],
      [30_000, 0, null],
      [0, 25_000, 1_195_000],
    ]);
    expect(lines[0]!.extractedUtr).toBe('330112345678');
    expect(lines[1]!.narration).toBe('NEFT FROM KUMAR for invoice 77');
    expect(lines[4]!.narration).toBe('TRANSFER');
  });

  it('ignores rows that do not start with a date or carry too many amounts', () => {
    const lines = generic.parse([
      ['Statement of account'],
      ['01-11-2026', 'A', '1.00', '2.00', '3.00', '4.00'],
      ['hello', '100.00'],
      ['01-11-2026', 'SALARY', '50,000.00 Cr', '50,000.00'],
    ]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ creditPaise: 5_000_000, balancePaise: 5_000_000 });
  });

  it('a statement generated for arbitrary data round-trips', async () => {
    const d = (day: number) => new Date(Date.UTC(2026, 9, day) - 330 * 60_000);
    const buf = await makeStatementPdf({
      bank: 'hdfc', accountNo: '50100012349981', holder: 'X', opening: 100_00,
      lines: [
        { date: d(1), narration: 'UPI-A-a@ok-330100000001', credit: 1_000_00 },
        { date: d(2), narration: 'CHQ PAID 000111', ref: '000111', debit: 250_50 },
      ],
    });
    const r = await parsePdfStatement(buf, {});
    expect('error' in r).toBe(false);
    const ok = r as PdfStatementResult;
    expect(ok.accountLast4).toBe('9981');
    expect(ok.lines.map((l) => l.balancePaise)).toEqual([1_100_00, 849_50]);
  });
});

describe('statement vs invoice routing', () => {
  it('scores statements ≥ 0.6 and the tax invoice < 0.6', async () => {
    for (const f of ['sbi.pdf', 'hdfc.pdf', 'icici.pdf', 'axis.pdf', 'generic.pdf']) {
      const { text } = await pdfTextRows(fixture(f));
      expect(scoreStatementText(text).score, f).toBeGreaterThanOrEqual(0.6);
    }
    const { text } = await pdfTextRows(fixture('invoice.pdf'));
    const s = scoreStatementText(text);
    expect(s.score).toBeLessThan(0.6);
    expect(s.bank).toBeNull();
    expect(await parsePdfStatement(fixture('invoice.pdf'))).toEqual({ error: 'not_statement' });
  });

  it('reports the bank of a statement', async () => {
    const { text } = await pdfTextRows(fixture('axis.pdf'));
    expect(scoreStatementText(text).bank).toBe('axis');
    expect(scoreStatementText((await pdfTextRows(fixture('generic.pdf'))).text).bank).toBe('generic');
  });
});

describe('password-protected PDFs', () => {
  it('no password → needs_password', async () => {
    expect(await parsePdfStatement(fixture('axis-locked.pdf'))).toEqual({ error: 'needs_password' });
  });
  it('wrong password → wrong_password', async () => {
    expect(await parsePdfStatement(fixture('axis-locked.pdf'), { password: 'nope' })).toEqual({ error: 'wrong_password' });
  });
  it('right password → parsed', async () => {
    const r = await parsed('axis-locked.pdf', 'kovai123');
    expect(r.template).toBe('axis');
    expect(r.lines).toHaveLength(EXPECT.count);
    expect(r.closing).toBe(EXPECT.closing);
  });
});

async function pdfWith(rows: string[][]): Promise<Uint8Array> {
  const doc = new PDFDocument({ size: 'A4', margin: 30 });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((r) => doc.on('end', () => r(Buffer.concat(chunks))));
  doc.fontSize(8);
  const xs = [30, 110, 380, 470];
  rows.forEach((r, i) => r.forEach((c, j) => doc.text(c, xs[Math.min(j, xs.length - 1)]!, 30 + i * 12, { lineBreak: false })));
  doc.end();
  return new Uint8Array(await done);
}

describe('balance validation and edge cases', () => {
  it('a broken running balance fails with the 1-based row', async () => {
    const buf = await pdfWith([
      ['Statement of Account'],
      ['Account Number : XXXXXX1111   IFSC : SBIN0000001'],
      ['Opening Balance : 1,000.00'],
      ['Date', 'Particulars', 'Amount', 'Balance'],
      ['01/11/2026', 'UPI/DR/330100000001/A', '100.00 Dr', '900.00'],
      ['02/11/2026', 'UPI/CR/330100000002/B', '50.00 Cr', '960.00'],
      ['03/11/2026', 'CASH', '10.00 Dr', '950.00'],
      ['04/11/2026', 'CASH', '10.00 Dr', '940.00'],
      ['Closing Balance : 940.00'],
    ]);
    expect(await parsePdfStatement(buf)).toEqual({ error: 'balance_mismatch', row: 2 });
  });

  it('a PDF without text → no_text', async () => {
    const doc = new PDFDocument({ size: 'A4' });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    const done = new Promise<Buffer>((r) => doc.on('end', () => r(Buffer.concat(chunks))));
    doc.rect(50, 50, 100, 100).fill('#333');
    doc.end();
    expect(await parsePdfStatement(new Uint8Array(await done))).toEqual({ error: 'no_text' });
  });
});

describe('detectAccountLast4 / detectBankName', () => {
  it('finds the masked account in the header, else in the file name', () => {
    expect(detectAccountLast4('Account Number : XXXXXXX4417\nIFSC Code : SBIN0000881')).toBe('4417');
    expect(detectAccountLast4('A/c No. 50100012345678')).toBe('5678');
    expect(detectAccountLast4('Acct # ****-9921 statement')).toBe('9921');
    expect(detectAccountLast4('Account Name : KOVAI TEXTILES', 'Acct_XXXX3310_Nov.pdf')).toBe('3310');
    expect(detectAccountLast4('nothing here', 'stmt_918020045677812.pdf')).toBe('7812');
    expect(detectAccountLast4('nothing here', 'statement_nov_2026.pdf')).toBeNull();
    expect(detectAccountLast4('nothing here')).toBeNull();
  });

  it('names the bank from the header or the IFSC prefix, not from narrations', () => {
    expect(detectBankName('State Bank of India\nStatement of Account')).toBe('SBI');
    expect(detectBankName('CITY UNION BANK\nACCOUNT STATEMENT\nAccount Number XXXXXX1234')).toBe('City Union Bank');
    expect(detectBankName('Union Bank of India\nStatement')).toBe('Union Bank of India');
    expect(detectBankName('Branch Coimbatore IFSC KVBL0001234\nStatement')).toBe('Karur Vysya Bank');
    expect(detectBankName('HDFC BANK LTD\nAccount Statement')).toBe('HDFC Bank');
    expect(detectBankName('Statement\nIFSC Code : ICIC0000123')).toBe('ICICI Bank');
    expect(detectBankName('Statement\nIFSC: UTIB0000064')).toBe('Axis Bank');
    expect(detectBankName('Statement\nIFSC : SBIN0001234')).toBe('SBI');
    expect(
      detectBankName('Kovai Urban Co-operative Bank\nIFSC : KUCB0000042\nDate  Particulars  Amount  Balance\n01/11/2026  UPI/HDFC Bank/x@sbi  10.00  20.00'),
    ).toBeNull();
  });
});

describe('joinNarrationAbove (description printed above its date line, City Union Bank mPassbook)', () => {
  it('gives each description to the dated row below it, and returns spill from the cheque column', async () => {
    const { joinNarrationAbove } = await import('./statement-pdf');
    const rows = [
      ['DATE', 'DESCRIPTION', 'CHEQUE NO', 'DEBIT', 'CREDIT', 'BALANCE'],
      ['', 'TO ONL UPI/DR/403512429716/JIO RECH', '', '', '', ''],
      ['01/11/2026', '', '', '50.00', '', '37,094.46'],
      ['', 'BY ONL UPI/CR/630609167339/SAMITHA', '/SBIN/SAMITHAKRI/U::00032', '', '', ''],
      ['02/11/2026', '', '', '', '50.00', '37,144.46'],
    ];
    expect(joinNarrationAbove(rows).slice(1)).toEqual([
      ['01/11/2026', 'TO ONL UPI/DR/403512429716/JIO RECH', '', '50.00', '', '37,094.46'],
      ['02/11/2026', 'BY ONL UPI/CR/630609167339/SAMITHA/SBIN/SAMITHAKRI/U::00032', '', '', '50.00', '37,144.46'],
    ]);
  });

  it('leaves ordinary wrapped descriptions (below their date line) alone', async () => {
    const { joinNarrationAbove } = await import('./statement-pdf');
    const rows = [
      ['Date', 'Narration', 'Withdrawal', 'Deposit', 'Balance'],
      ['01/11/2026', 'UPI/ARUN STORES', '50.00', '', '950.00'],
      ['', 'GROCERY', '', '', ''],
      ['02/11/2026', 'NEFT SALARY', '', '100.00', '1,050.00'],
    ];
    expect(joinNarrationAbove(rows)).toEqual(rows);
  });
});

describe('a description that starts beside the date', () => {
  const head = ['Date', 'Narration', 'Chq./Ref.No.', 'Value Dt', 'Withdrawal Amt.', 'Deposit Amt.', 'Closing Balance'];
  it('is split from the date, and its next lines stay with it', () => {
    const r = joinNarrationAbove([head, ['04/06/26 NEFT', '', 'R77', '04/06/26', '', '900.00', '1,900.00'], ['M', '', '', '', '', '', ''], ['', 'ORE WORDS', '', '', '', '', '']]);
    expect(r[1]).toEqual(['04/06/26', 'NEFT', 'R77', '04/06/26', '', '900.00', '1,900.00']);
    expect(r[2]![1]).toBe('M');
  });
  it('a time beside the date stays there', () => {
    expect(joinNarrationAbove([head, ['04/06/26 10:15', 'UPI', '', '04/06/26', '', '9.00', '10.00']])[1]![0]).toBe('04/06/26 10:15');
  });
});
