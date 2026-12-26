/** Balance sheets as openings: both layouts, group totals, and what does not add up (made-up names). */
import { describe, expect, it } from 'vitest';
import { balanceSheetRows } from './balance-sheet';
import { readOpeningBalances } from './trial-balance';

const read = (rows: string[][]) => { const b = balanceSheetRows(rows)!; const r = readOpeningBalances(b.rows); return { ...r, issues: [...b.issues, ...r.issues], got: Object.fromEntries(r.rows.map((x) => [x.ledger, `${x.paise / 100} ${x.type} · ${x.group}`])) }; };

describe('liabilities beside assets', () => {
  it('inner lines under a group total: the lines are taken, the total only checked', () => {
    const r = read([
      ['Lotus Tiles'], ['Balance Sheet as at 31-Mar-26'],
      ['Liabilities', '', 'Amount', 'Assets', '', 'Amount'],
      ['Capital Account', '', '4,00,000', 'Fixed Assets', '', '80,000'],
      ['Asha Capital', '4,20,000', '', 'Furniture', '80,000', ''],
      ['Less: Drawings', '20,000', '', 'Sundry Debtors', '', '1,50,000'],
      ['Sundry Creditors', '', '1,00,000', 'Coimbatore Computers', '1,00,000', ''],
      ['Meridian Boards', '1,00,000', '', 'Velan Stores', '50,000', ''],
      ['', '', '', 'Closing Stock', '', '1,50,000'],
      ['', '', '', 'HDFC Bank XX4417', '', '1,20,000'],
      ['Total', '', '5,00,000', 'Total', '', '5,00,000'],
    ]);
    expect(r.issues).toEqual([]);
    expect(r.asOf).toBe('2026-03-31');
    expect(r.totals.dr).toBe(r.totals.cr);
    expect(r.got).toEqual({
      'Asha Capital': '420000 cr · Capital Account', Drawings: '20000 dr · Capital Account', 'Meridian Boards': '100000 cr · Sundry Creditors',
      Furniture: '80000 dr · Fixed Assets', 'Coimbatore Computers': '100000 dr · Sundry Debtors', 'Velan Stores': '50000 dr · Sundry Debtors',
      'Closing Stock': '150000 dr · Stock-in-Hand', 'HDFC Bank XX4417': '120000 dr · Bank Accounts',
    });
  });
  it('one amount column each; the last liability heading does not reach the assets', () => {
    const r = read([['Balance Sheet as on 31-08-2026'], ['Capital & Liabilities', 'Rs', 'Property & Assets', 'Rs'], ['Asha Capital', '90,000', 'Zenith Bond', '10,000'], ['Current Liabilities', '', 'Cash in hand', '1,00,000'], ['Audit fees payable', '20,000', '', '']]);
    expect(r.rows.find((x) => x.ledger === 'Zenith Bond')?.group).toBeNull();
    expect(r.got['Audit fees payable']).toBe('20000 cr · Current Liabilities');
  });
  it('a total that its lines do not make, or an amount that cannot be read, is said', () => {
    const r = read([['Balance Sheet as on 31-08-2026'], ['Liabilities', 'Amount', 'Assets', 'Amount'], ['Asha Capital', '90,000', 'Cash', '9O,000'], ['Total', '95,000', 'Total', '90,000']]);
    expect(r.issues.join(' | ')).toMatch(/liabilities add up to ₹90,000\.00, the printed total is ₹95,000\.00/);
    expect(r.issues.join(' | ')).toMatch(/Cash \(row 3\): the amount cannot be read/);
  });
});

it('one under the other', () => {
  const r = read([['Balance Sheet as at 31st August 2026'], ['Particulars', 'Note', 'Amount'], ['I. Equity and Liabilities'], ['Asha Capital', '1', '50,000'], ['II. Assets'], ['Stock in trade', '2', '30,000'], ['Cash in hand', '3', '20,000'], ['Total', '', '50,000']]);
  expect(r.got).toEqual({ 'Asha Capital': '50000 cr · Capital Account', 'Stock in trade': '30000 dr · Stock-in-Hand', 'Cash in hand': '20000 dr · Cash-in-Hand' });
  expect(r.issues).toEqual([]);
});
it('a trial balance is not a balance sheet', () => {
  expect(balanceSheetRows([['Trial Balance as on 31-03-2026'], ['Particulars', 'Debit', 'Credit'], ['Cash', '5', '']])).toBeNull();
});

describe('trial balance: totals and headings', () => {
  it('group totals above their ledgers (two levels) are not counted twice', () => {
    const r = readOpeningBalances([['Trial Balance'], ['1-Apr-2025 to 31-Mar-2026'], ['Particulars', 'Closing Balance', ''], ['', 'Debit', 'Credit'],
      ['Capital Account', '', '70,000'], ['Asha Capital', '', '70,000'], ['Current Assets', '70,000', ''], ['Sundry Debtors', '50,000', ''], ['Velan Stores', '30,000', ''], ['Mani Traders', '20,000', ''], ['Cash-in-Hand', '20,000', ''], ['Cash', '20,000', ''], ['Grand Total', '70,000', '70,000']]);
    expect(r.asOf).toBe('2026-03-31');
    expect(r.rows.map((x) => [x.ledger, x.group])).toEqual([['Asha Capital', 'Capital Account'], ['Velan Stores', 'Sundry Debtors'], ['Mani Traders', 'Sundry Debtors'], ['Cash', 'Cash-in-Hand']]);
    expect(r.totals).toEqual({ dr: 7_000_000, cr: 7_000_000 });
  });
  it('a flat list whose next line happens to have the same amount keeps both', () => {
    const r = readOpeningBalances([['Trial Balance as on 31-03-2026'], ['Particulars', 'Debit', 'Credit'], ['Sundry Debtors', '25,000', ''], ['HDFC Bank', '25,000', ''], ['Asha Capital', '', '50,000']]);
    expect(r.rows).toHaveLength(3);
    expect(r.rows[0]).toMatchObject({ ledger: 'Sundry Debtors', group: 'Sundry Debtors' });
  });
  it('an unreadable amount is an issue, a nil line is known as nil', () => {
    const r = readOpeningBalances([['Trial Balance as on 31-03-2026'], ['Particulars', 'Debit', 'Credit'], ['Cash', '1,2x', ''], ['HDFC Bank', '0.00', '']]);
    expect(r.issues.join()).toMatch(/Cash/);
    expect(r.zero).toEqual(['HDFC Bank']);
  });
});
