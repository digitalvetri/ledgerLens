import { describe, expect, it } from 'vitest';
import { cashBookChecks, readCashBook, splitParticulars } from './cash-book';

describe('cash book', () => {
  const book = [
    ['Cash Book — Nov 2026'],
    ['Date', 'Particulars', 'Receipts', 'Payments', 'Balance'],
    ['01/11/2026', 'Opening Balance', '5,000', '', '5,000'],
    ['01/11/2026', 'Cash sale', '2,000', '', '7,000'],
    ['', 'Tea expenses', '', '150', '6,850'],
    ['03/11/2026', 'Paid to Ramco Cotton for yarn', '', '4,000', '2,850'],
    ['04/11/2026', 'Cash withdrawn from bank', '10,000', '', '12,850'],
    ['', 'Closing Balance', '', '', '12,850'],
  ];

  it('reads receipts / payments, carries the date down, finds the opening, party and bank transfers', () => {
    const r = readCashBook(book);
    expect(r.openingPaise).toBe(500_000);
    expect(r.closingPrintedPaise).toBe(1_285_000);
    expect(r.rows.map((x) => [x.date, x.direction, x.amountPaise, x.party, x.purpose, x.transfer])).toEqual([
      ['2026-11-01', 'in', 200_000, null, 'Cash sale', false],
      ['2026-11-01', 'out', 15_000, null, 'Tea expenses', false],
      ['2026-11-03', 'out', 400_000, 'Ramco Cotton', 'yarn', false],
      ['2026-11-04', 'in', 1_000_000, null, 'Cash withdrawn from bank', true],
    ]);
    expect(cashBookChecks(r, null)).toEqual({ closingPaise: 1_285_000, problem: null });
  });

  it('catches a balance that disagrees and cash below zero, naming the row', () => {
    const bad = book.map((row) => (row[1] === 'Tea expenses' ? ['', 'Tea expenses', '', '1,500', '6,850'] : row));
    expect(cashBookChecks(readCashBook(bad), null).problem).toMatch(/row 5 .*balance is ₹6,850.00 but the cash works out to ₹5,500.00/);
    const neg = readCashBook([['Date', 'Particulars', 'Amount', 'Dr/Cr'], ['01/11/2026', 'Opening balance', '100', 'Dr'], ['02/11/2026', 'Rent', '500', 'Cr']]);
    expect(cashBookChecks(neg, null).problem).toMatch(/below zero on 2026-11-02/);
  });

  it('reads the two-sided book (receipts left, payments right)', () => {
    const r = readCashBook([
      ['Date', 'Particulars', 'Amount', 'Date', 'Particulars', 'Amount'],
      ['01/11/2026', 'To Balance b/f', '1,000', '01/11/2026', 'By Salary', '600'],
      ['02/11/2026', 'To Kumar Yarns', '300', '', 'By Balance c/d', '700'],
    ]);
    expect(r.openingPaise).toBe(100_000);
    expect(r.rows.map((x) => [x.date, x.direction, x.amountPaise, x.purpose, x.named])).toEqual([['2026-11-01', 'out', 60_000, 'Salary', true], ['2026-11-02', 'in', 30_000, 'Kumar Yarns', true]]);
    expect(cashBookChecks(r, null)).toEqual({ closingPaise: 70_000, problem: null });
  });

  it('splits who from what', () => {
    expect(splitParticulars('Received from Velan Mills against INV 12')).toEqual({ party: 'Velan Mills', purpose: 'INV 12', named: false });
    expect(splitParticulars('Courier charges')).toEqual({ party: null, purpose: 'Courier charges', named: false });
    expect(splitParticulars('By Salary')).toEqual({ party: null, purpose: 'Salary', named: true });
  });
});
