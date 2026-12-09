import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { detectDateFormat } from './dates';
import { applyMapping, findHeaderRow, headerFingerprint, parseAmountCell, readStatement, suggestMapping } from './statement';

const fx = (f: string) => readFileSync(fileURLToPath(new URL(`../fixtures/statements/${f}`, import.meta.url)));

async function load(file: string, buf = fx(file)) {
  const { rows } = await readStatement(buf, file);
  const headerRow = findHeaderRow(rows);
  const headers = rows[headerRow - 1]!;
  const columnMap = suggestMapping(headers);
  const dateCol = headers.indexOf(columnMap.date);
  const dateFormat = detectDateFormat(rows.slice(headerRow, headerRow + 10).map((r) => r[dateCol] ?? '').filter((v) => /\d/.test(v)))!;
  return { rows, headerRow, headers, columnMap, dateFormat, ...applyMapping(rows, { columnMap, dateFormat, headerRow }) };
}

describe('statement parsing per bank', () => {
  it('HDFC (preamble, DD/MM/YY, withdrawal/deposit)', async () => {
    const r = await load('hdfc.csv');
    expect(r.headerRow).toBe(5);
    expect(r.dateFormat).toBe('DD/MM/YY');
    expect(r.columnMap).toMatchObject({ date: 'Date', narration: 'Narration', ref: 'Chq./Ref.No.', debit: 'Withdrawal Amt.', credit: 'Deposit Amt.', balance: 'Closing Balance' });
    expect(r.lines).toHaveLength(4);
    expect(r.lines[0]).toMatchObject({ debitPaise: 320000, creditPaise: 0, extractedUtr: '330198765432', balancePaise: 12080000 });
    expect(r.lines[1]).toMatchObject({ creditPaise: 1250000, extractedUtr: '330112345678' });
    expect(r.lines[2]!.extractedUtr).toBeNull(); // NEFT
    expect(r.lines[3]!.extractedUtr).toBeNull(); // IMPS
    expect(r.lines[0]!.postedAt.toISOString()).toBe('2026-10-26T18:30:00.000Z');
  });
  it('SBI (DD MMM YYYY, Debit/Credit)', async () => {
    const r = await load('sbi.csv');
    expect(r.dateFormat).toBe('DD MMM YYYY');
    expect(r.columnMap).toMatchObject({ date: 'Txn Date', narration: 'Description', debit: 'Debit', credit: 'Credit' });
    expect(r.lines.map((l) => l.extractedUtr)).toEqual(['330198765432', '330112345678', null]);
    expect(r.lines[2]!.creditPaise).toBe(700000);
  });
  it('ICICI (Transaction Remarks, INR headers, 0.00 cells)', async () => {
    const r = await load('icici.csv');
    expect(r.columnMap.narration).toBe('Transaction Remarks');
    expect(r.columnMap.date).toBe('Transaction Date');
    expect(r.dateFormat).toBe('DD/MM/YYYY');
    expect(r.lines).toHaveLength(3);
    expect(r.lines[0]).toMatchObject({ debitPaise: 320000, creditPaise: 0, extractedUtr: '330198765432' });
    expect(r.lines[2]).toMatchObject({ debitPaise: 1500000, extractedUtr: null });
  });
  it('Axis (PARTICULARS, DR/CR, DD-MM-YYYY)', async () => {
    const r = await load('axis.csv');
    expect(r.columnMap).toMatchObject({ date: 'Tran Date', narration: 'PARTICULARS', debit: 'DR', credit: 'CR', balance: 'BAL' });
    expect(r.dateFormat).toBe('DD-MM-YYYY');
    expect(r.lines.map((l) => l.extractedUtr)).toEqual(['330198765432', '330112345678', null]);
  });
  it('XLSX with single Amount + Dr/Cr column and Date cells', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Statement');
    ws.addRow(['Kotak Mahindra Bank']);
    ws.addRow(['Date', 'Description', 'Ref No', 'Amount', 'Dr / Cr', 'Balance']);
    ws.addRow([new Date(Date.UTC(2026, 9, 27)), 'UPI/KUMAR YARNS/330198765432/Inv 2231', 'UPI-330198765432', 3200, 'DR', 120800]);
    ws.addRow([new Date(Date.UTC(2026, 9, 27)), 'UPI/SRI RAM/330112345678/Payment', '', '12,500.00', 'CR', 133300]);
    ws.addRow(['', 'Closing balance', '', '', '', 133300]);
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    const r = await load('kotak.xlsx', buf);
    expect(r.headerRow).toBe(2);
    expect(r.columnMap).toMatchObject({ amount: 'Amount', drcr: 'Dr / Cr', debit: null, credit: null });
    expect(r.dateFormat).toBe('DD/MM/YYYY');
    expect(r.lines).toHaveLength(2);
    expect(r.lines[0]).toMatchObject({ debitPaise: 320000, creditPaise: 0, extractedUtr: '330198765432' });
    expect(r.lines[1]).toMatchObject({ debitPaise: 0, creditPaise: 1250000 });
    expect(r.errors).toEqual([]);
  });
  it('reports unparseable rows and rejects unsupported files', async () => {
    const rows = [['Date', 'Narration', 'Debit', 'Credit'], ['32/13/2026', 'x', '1', ''], ['27/10/2026', 'y', 'abc', '']];
    const r = applyMapping(rows, { columnMap: { date: 'Date', narration: 'Narration', debit: 'Debit', credit: 'Credit' }, dateFormat: 'DD/MM/YYYY', headerRow: 1 });
    expect(r.lines).toEqual([]);
    expect(r.errors.map((e) => e.row)).toEqual([2, 3]);
    await expect(readStatement(Buffer.from('x'), 'a.pdf')).rejects.toThrow(/unsupported/);
  });
  it('header fingerprint is stable across case/punctuation', () => {
    expect(headerFingerprint(['Date', 'Narration', 'Withdrawal Amt.'])).toBe(headerFingerprint(['date', 'NARRATION', 'withdrawal amt']));
    expect(headerFingerprint(['Date', 'Narration'])).not.toBe(headerFingerprint(['Date', 'Particulars']));
  });
  it('parseAmountCell', () => {
    expect(parseAmountCell('1,250.00')).toEqual({ paise: 125000, negative: false, drcr: null });
    expect(parseAmountCell('1250 Dr')).toEqual({ paise: 125000, negative: false, drcr: 'dr' });
    expect(parseAmountCell('(500)')).toEqual({ paise: 50000, negative: true, drcr: null });
    expect(parseAmountCell('-')).toEqual({ paise: 0, negative: false, drcr: null });
    expect(parseAmountCell('12.345')).toEqual({ paise: 1234, negative: false, drcr: null });
    expect(parseAmountCell('abc')).toBeNull();
  });
});

describe('looksLikeBankStatement', () => {
  it('bank layouts pass; registers and lists do not', async () => {
    const { looksLikeBankStatement } = await import('./statement');
    expect(looksLikeBankStatement([['Txn Date', 'Description', 'Withdrawal', 'Deposit', 'Balance']])).toBe(true);
    expect(looksLikeBankStatement([['SBI'], ['Account 1234'], ['Date', 'Narration', 'Debit', 'Credit', 'Balance']])).toBe(true);
    expect(looksLikeBankStatement([['Date', 'Particulars', 'Amount', 'Dr/Cr', 'Balance']])).toBe(true);
    expect(looksLikeBankStatement([['Party', 'Bill No', 'Bill Date', 'Amount', 'Due Date']])).toBe(false);
    expect(looksLikeBankStatement([['Date', 'Description', 'Amount']])).toBe(false);
    expect(looksLikeBankStatement([['Ref', 'Question', 'Client answer']])).toBe(false);
  });
});
