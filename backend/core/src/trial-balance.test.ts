import { describe, expect, it } from 'vitest';
import { asOfDate, readOpeningBalances } from './trial-balance';

describe('opening balances from a trial balance', () => {
  const tb = [
    ['Sakthi Fabrics'], ['Trial Balance as on 31-03-2026'], [],
    ['Particulars', 'Debit', 'Credit'],
    ['Capital Account', '', ''], ['Ravi Capital', '', '5,00,000.00'],
    ['Sundry Debtors', '', ''], ['Kumar Yarns', '1,20,000', ''], ['Velan Mills', '30,000', ''],
    ['Sundry Creditors', '', ''], ['Ramco Cotton', '', '80,000'],
    ['HDFC Bank CA 7788', '3,42,000', ''], ['Cash', '8,000', ''], ['Furniture', '80,000', ''],
    ['Grand Total', '5,80,000', '5,80,000'],
  ];
  it('reads ledgers, their groups from the headings / names, Dr/Cr and the date', () => {
    const r = readOpeningBalances(tb);
    expect(r.asOf).toBe('2026-03-31');
    expect(r.rows.map((x) => [x.ledger, x.group, x.paise, x.type])).toEqual([
      ['Ravi Capital', 'Capital Account', 50_000_000, 'cr'],
      ['Kumar Yarns', 'Sundry Debtors', 12_000_000, 'dr'],
      ['Velan Mills', 'Sundry Debtors', 3_000_000, 'dr'],
      ['Ramco Cotton', 'Sundry Creditors', 8_000_000, 'cr'],
      ['HDFC Bank CA 7788', 'Bank Accounts', 34_200_000, 'dr'],
      ['Cash', 'Cash-in-Hand', 800_000, 'dr'],
      ['Furniture', 'Fixed Assets', 8_000_000, 'dr'],
    ]);
    expect(r.totals).toEqual({ dr: 58_000_000, cr: 58_000_000 });
  });
  it('a ledger master with an "Opening <date>" column and Dr/Cr (blank openings skipped)', () => {
    const r = readOpeningBalances([
      ['Ledger', 'Group', 'Opening 30-09-2026', 'Dr/Cr'],
      ['Capital Account - Proprietor', 'Capital Account', '600000', 'Cr'],
      ['Output CGST', 'Duties & Taxes', '', ''],
      ['Cash', 'Cash-in-Hand', '25000', 'Dr'],
    ]);
    expect(r.rows.map((x) => [x.ledger, x.group, x.paise, x.type])).toEqual([
      ['Capital Account - Proprietor', 'Capital Account', 60_000_000, 'cr'],
      ['Cash', 'Cash-in-Hand', 2_500_000, 'dr'],
    ]);
    expect(r.asOf).toBe('2026-09-30');
  });

  it('a debtors list with Amount and Dr/Cr', () => {
    const r = readOpeningBalances([['Customer', 'Outstanding', 'Dr/Cr'], ['Kumar Yarns', '1,20,000', 'Dr'], ['Advance Co', '5,000', 'Cr']], { defaultGroup: 'Sundry Debtors' });
    expect(r.rows.map((x) => [x.ledger, x.group, x.paise, x.type])).toEqual([['Kumar Yarns', 'Sundry Debtors', 12_000_000, 'dr'], ['Advance Co', 'Sundry Debtors', 500_000, 'cr']]);
  });
  it('dates', () => expect(asOfDate('Balance Sheet as at 31st March 2026')).toBe('2026-03-31'));
});

describe('bill-wise opening lists', () => {
  it('keeps each pending bill with its printed date; the party balance is still one total', () => {
    const r = readOpeningBalances([
      ['Sundry Debtors as on 31-03-2026'],
      ['Party Name', 'Bill No', 'Bill Date', 'Due Date', 'Amount'],
      ['Kumar Yarns', 'LE/90', '12-02-2026', '14-03-2026', '10,000'],
      ['Kumar Yarns', 'LE/97', '', '', '5,000'],
      ['Ravi Traders', 'LE/99', '20/3/26', '', '2,500'],
    ], { defaultGroup: 'Sundry Debtors' });
    expect(r.rows.map((x) => [x.ledger, x.paise, x.type])).toEqual([['Kumar Yarns', 1_500_000, 'dr'], ['Ravi Traders', 250_000, 'dr']]);
    expect(r.bills.map((b) => [b.ledger, b.billRef, b.billDate, b.dueDate, b.paise])).toEqual([
      ['Kumar Yarns', 'LE/90', '2026-02-12', '2026-03-14', 1_000_000],
      ['Kumar Yarns', 'LE/97', null, null, 500_000],
      ['Ravi Traders', 'LE/99', '2026-03-20', null, 250_000],
    ]);
  });
  it('a list without bill numbers has no bills', () => {
    expect(readOpeningBalances([['Particulars', 'Debit', 'Credit'], ['Kumar Yarns', '100', '']]).bills).toEqual([]);
  });
});
