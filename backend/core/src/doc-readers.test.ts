/** Column readers on the layouts clients actually send (Digital Vetri test pack). */
import { describe, expect, it } from 'vitest';
import { readOpeningBalances } from './trial-balance';
import { readPaymentRecords } from './payment-records';
import { registerInvoices } from './register-invoices';
import { isoOf, money } from './doc-facts';

describe('client layouts', () => {
  it('a bill-wise debtors list ("Pending Amt") gives one balance per party', () => {
    const r = readOpeningBalances([['Party', 'Bill No', 'Bill Dt', 'Due Dt', 'Pending Amt'], ['Kovai Textiles Pvt Ltd', 'DV/245', '10.03.2026', '09.04.2026', '118000'], ['Erode Spinners Ltd', 'DV/041', '12.07.2026', '', '59000'], ['Erode Spinners Ltd', 'DV/058', '28.08.2026', '', '35400']], { defaultGroup: 'Sundry Debtors' });
    expect(r.rows.map((x) => [x.ledger, x.paise, x.type])).toEqual([['Kovai Textiles Pvt Ltd', 11_800_000, 'dr'], ['Erode Spinners Ltd', 9_440_000, 'dr']]);
  });
  it('a creditors list ("Net payable"): a minus figure (advance paid) is a debit', () => {
    const r = readOpeningBalances([['Supplier', 'Bills pending', 'Advance paid', 'Net payable'], ['CCP', '112180', '0', '112180'], ['Mumbai Cloud Licensing LLP', '0', '20000', '-20000']], { defaultGroup: 'Sundry Creditors' });
    expect(r.rows.map((x) => [x.ledger, x.paise, x.type])).toEqual([['CCP', 11_218_000, 'cr'], ['Mumbai Cloud Licensing LLP', 2_000_000, 'dr']]);
  });
  it('an advance register ("Recd/Paid", "Advance") gives each side', () => {
    const r = readPaymentRecords([['Party', 'Recd/Paid', 'Date', 'Advance', 'Adjusted against', 'Adjusted', 'Balance'], ['Kerala Coir Exports', 'Received', '16/11/2026', '25000', '—', '0', '25000'], ['Mumbai Cloud Licensing LLP', 'Paid', '25/11/2026', '20000', '—', '0', '20000']], 'advances');
    expect(r.records.map((x) => [x.party, x.side, x.amountPaise])).toEqual([['Kerala Coir Exports', 'customer', 2_500_000], ['Mumbai Cloud Licensing LLP', 'supplier', 2_000_000]]);
  });
  it('a sales register with "Inv Dt" / "Inv Value" / "R/O" columns under a title', () => {
    const r = registerInvoices([['DIGITAL VETRI — Sales Register'], ['01-10-2026 to 30-11-2026'], ['Inv Dt', 'Inv No', 'Customer', 'GSTIN', 'Taxable', 'CGST', 'SGST', 'IGST', 'R/O', 'Inv Value', 'Remarks'], ['05/10/2026', 'DV/26-27/101', 'Kovai Textiles Pvt Ltd', '33AABCK4821M1Z7', '95000', '8550', '8550', '0', '0', '112100', '']], 'sales', { name: 'Digital Vetri' });
    expect(r.invoices).toHaveLength(1);
    expect(r.invoices[0]).toMatchObject({ invoice_no: 'DV/26-27/101', total: '112100' });
  });
  it('printed money and dates', () => {
    expect(money('₹1,18,000.00')).toBe(11_800_000);
    expect(money('(500)')).toBe(-50_000);
    expect(money('')).toBeNull();
    expect(isoOf('14-Oct-2026')).toBe('2026-10-14');
    expect(isoOf('05/10/2026')).toBe('2026-10-05');
  });
});

describe('registerInvoices: what a row is', () => {
  const rows = (type: string, total: string) => [['Date', 'Party', 'Bill No', 'Taxable Value', 'Total', 'Type'], ['05/10/2026', 'Velan', 'A/1', total, total, type]];
  const one = (side: 'sales' | 'purchase', type: string, total = '100') => registerInvoices(rows(type, total), side, { name: 'X' }).invoices[0]!;
  it('a credit sale is a sale; notes are told by their type or a minus amount; capital goods are marked', () => {
    expect(one('sales', 'Credit').is_credit_or_debit_note).toBe(false);
    expect(one('sales', 'Credit Note').is_credit_or_debit_note).toBe(true);
    expect(one('sales', 'Debit Note').is_credit_or_debit_note).toBe(false);
    expect(one('purchase', 'Debit Note').is_credit_or_debit_note).toBe(true);
    expect(one('purchase', 'Goods', '-100').is_credit_or_debit_note).toBe(true);
    expect(one('purchase', 'Capital goods').capital_goods).toBe(true);
  });
  it('no total column: the row adds up to it', () => {
    const r = registerInvoices([['Date', 'Supplier', 'Bill No', 'Taxable', 'CGST', 'SGST'], ['05/10/2026', 'Velan', 'A/1', '1,000', '90', '90']], 'purchase', { name: 'X' });
    expect(r.invoices[0]!.total).toBe('1180.00');
  });
});
