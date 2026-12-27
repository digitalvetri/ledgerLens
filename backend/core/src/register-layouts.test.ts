/** Registers as different clients keep them (all names made up). */
import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { registerColumns, registerInvoices, registerSheets } from './register-invoices';
import { readSheets } from './statement';

const me = { name: 'Lotus Labs' };
const read = (rows: string[][], side: 'sales' | 'purchase' = 'sales') => registerInvoices(rows, side, me);
const totals = (rows: string[][], side?: 'sales' | 'purchase') => read(rows, side).invoices.map((i) => i.total);

describe('where the amount of a row is', () => {
  const head = ['DATE', 'INVOICE NO', 'Done by', 'NAME', 'PROJECT NAME', 'Currency', 'Currency Value', 'TAXABLE VALUE', 'EXPORT', 'Charges', 'IGST', 'TOTAL'];
  const row = (no: string, o: Partial<Record<'cur' | 'fc' | 'tax' | 'exp' | 'chg' | 'igst' | 'tot', string>>) => ['05/10/2026', no, 'Mala', 'Cedar Inc', 'Trial batch', o.cur ?? '', o.fc ?? '', o.tax ?? '', o.exp ?? '', o.chg ?? '', o.igst ?? '', o.tot ?? ''];
  it.each([
    ['the total as given', { exp: '5000', tot: '5000' }, '5000'],
    ['only the export value', { cur: '$', fc: '100', exp: '8425.5' }, '8425.50'],
    ['a figure worked out by a formula', { exp: '47217.88792' }, '47217.89'],
    ['the same in the total', { tot: '47217.88792' }, '47217.89'],
    ['taxable value and GST', { tax: '1000', igst: '180' }, '1180.00'],
    ['the exchange rate beside it is not a charge', { cur: '$', fc: '100', exp: '8425.82', chg: '84.2582' }, '8425.82'],
    ['charges that may be extra: asked', { exp: '8000', chg: '250' }, ''],
    ['taxable and export value both: asked', { tax: '1900', exp: '12500' }, ''],
    ['a stray figure in the GST column: asked', { exp: '36000', igst: '268000' }, ''],
    ['nothing at all: asked', {}, ''],
  ])('%s', (_, o, want) => expect(totals([head, row('A/1', o)])).toEqual([want]));

  it('the customer is NAME, not PROJECT NAME or who did it', () => expect(read([head, row('A/1', { tot: '10' })]).invoices[0]!.buyer_name).toBe('Cedar Inc'));
  it('a cancelled invoice is not entered, and is named', () => {
    const c = row('A/2', {}); c[3] = 'CANCELLED';
    const r = read([head, row('A/1', { tot: '10' }), c]);
    expect([r.invoices.length, r.cancelled]).toEqual([1, ['A/2']]);
  });
  it('a remark that only mentions a cancelled cheque does not cancel the bill', () => {
    const c = row('A/2', { tot: '10' }); c[4] = 'cancelled cheque received';
    expect(read([head, c]).invoices).toHaveLength(1);
  });
});

describe('other layouts', () => {
  it('"Amount (INR)", client, due date before the bill date', () => {
    const r = read([['Sl', 'Due Date', 'Invoice Date', 'Project Name', 'Client', 'Inv No', 'Amount (INR)'], ['1', '30/11/2026', '01/11/2026', 'Site B', 'Palm Stores', 'P/7', '1,25,000']]);
    expect(r.invoices[0]).toMatchObject({ invoice_date: '01/11/2026', buyer_name: 'Palm Stores', total: '1,25,000' });
  });
  it('exempt sales in a column of their own, no total column', () => expect(totals([['Bill Date', 'Bill No', 'Customer', 'Taxable Value', 'Exempt Sales', 'CGST', 'SGST'], ['01/11/2026', '1', 'Palm', '1000', '', '90', '90'], ['02/11/2026', '2', 'Palm', '', '700', '', '']])).toEqual(['1180.00', '700.00']));
  it('a purchase register', () => expect(read([['Bill Dt', 'Bill No', 'Vendor Name', 'Item Name', 'Bill Value'], ['01/11/2026', 'V/1', 'Neem Traders', 'Glass', '472.5']], 'purchase').invoices[0]).toMatchObject({ seller_name: 'Neem Traders', total: '472.5' }));
  it('a column it does not know is named when the amount is missing', () => expect(read([['Date', 'Bill No', 'Customer', 'Total', 'Jobwork Receipts'], ['01/11/2026', '1', 'Palm', '', '900']]).unread).toEqual(['Jobwork Receipts']));
  it('headings are told once each', () => expect([...registerColumns(['Date', 'Name', 'Customer', 'Total']).entries()]).toEqual([[0, 'date'], [2, 'party'], [3, 'total']]));
});

describe('a workbook', () => {
  const sales = [['Date', 'Bill No', 'Customer', 'Total'], ['01/11/2026', '1', 'Palm', '900']];
  const lines = [['Neem Traders', '100', '18', '118'], ['Neem Traders', '200', '36', '236'], ['Oak Mart', '50', '9', '59']];
  it('says which sheet was not read, and why', () => {
    const r = registerSheets([{ name: 'Sales', rows: sales }, { name: 'Purchase', rows: [['NAME', 'TAXABLE VALUE', 'IGST', 'TOTAL'], ...lines] }, { name: 'Sheet3', rows: lines }, { name: 'Notes', rows: [['Prepared by Mala']] }], 'sales', me);
    expect(r.invoices).toHaveLength(1);
    expect(r.skipped).toEqual(['Purchase (no Date or Invoice no column)', 'Sheet3 (no heading row)']);
  });
  it('formula figures come out of Excel as money; a small rate keeps its decimals', async () => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet('S').addRow([47217.88792, { formula: 'A1*2', result: 94435.77584 }, 84.25821, 2280.0000000000005, -1500.555, 12]);
    expect((await readSheets(Buffer.from(await wb.xlsx.writeBuffer()), 's.xlsx'))[0]!.rows[0]).toEqual(['47217.89', '94435.78', '84.25821', '2280', '-1500.56', '12'].map((v) => (v === '-1500.56' ? expect.stringMatching(/^-1500\.5[56]$/) : v)));
  });
});
