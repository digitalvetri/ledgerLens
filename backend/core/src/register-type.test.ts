import { describe, expect, it } from 'vitest';
import { registerInvoices } from './register-invoices';
import { readOpeningBalances } from './trial-balance';

const me = { name: 'Vetri', gstin: '33AAKFD7310T1ZQ' };
const head = ['Date', 'Supplier', 'GSTIN', 'Bill No', 'Taxable Value', 'CGST', 'SGST', 'IGST', 'Total', 'Type'];
const row = (no: string, type: string) => ['03-10-2026', 'Acme', '', no, '100', '9', '9', '0', '118', type];

describe("a purchase register's Type column", () => {
  it('tells capital goods from ordinary goods', () => {
    const r = registerInvoices([head, row('A/1', 'Capital goods'), row('A/2', 'Goods/Services'), row('A/3', '')], 'purchase', me);
    expect(r.invoices.map((i) => i.capital_goods)).toEqual([true, false, undefined]);
  });
  it('says nothing when no bill is marked as capital goods, or on a sales register', () => {
    expect(registerInvoices([head, row('A/1', 'Regular'), row('A/2', 'Regular')], 'purchase', me).invoices.every((i) => i.capital_goods === undefined)).toBe(true);
    expect(registerInvoices([head, row('A/1', 'Capital goods')], 'sales', me).invoices[0]!.capital_goods).toBeUndefined();
  });
});

describe('a ledger master', () => {
  it('lists the ledgers without a balance, under the group printed for them', () => {
    const r = readOpeningBalances([
      ['Ledger', 'Group', 'Opening 30-09-2026', 'Dr/Cr'],
      ['Cash', 'Cash-in-Hand', '25000', 'Dr'],
      ['Interest Received', 'Indirect Incomes', '', ''],
    ]);
    expect(r.rows.map((x) => x.ledger)).toEqual(['Cash']);
    expect(r.nil).toEqual([{ ledger: 'Interest Received', group: 'Indirect Incomes' }]);
  });
});
