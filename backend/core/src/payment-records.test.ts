import { describe, expect, it } from 'vitest';
import { readPaymentRecords } from './payment-records';

describe('payment records', () => {
  it('reads a customer receipts list: date, party, amount, mode, UTR and the invoice paid', () => {
    const r = readPaymentRecords([
      ['Receipts — Nov 2026'],
      ['Date', 'Received From', 'Amount', 'Mode', 'UTR / Cheque', 'Against Invoice'],
      ['04/11/2026', 'Kumar Yarns', '5,900.00', 'UPI', '512345678901', 'LE/1'],
      ['06-11-2026', 'Velan Mills', '10,000', 'Cheque', '004512', ''],
      ['Total', '', '15,900.00', '', '', ''],
    ], 'customer_payments');
    expect(r.records).toHaveLength(2);
    expect(r.records[0]).toMatchObject({ date: '2026-11-04', party: 'Kumar Yarns', amountPaise: 590_000, side: 'customer', mode: 'upi', ref: '512345678901', against: 'LE/1', advance: false, missing: [] });
    expect(r.records[1]).toMatchObject({ date: '2026-11-06', mode: 'cheque', against: null });
  });

  it('an advances register takes each row side from its Type column, and never guesses one', () => {
    const r = readPaymentRecords([
      ['Date', 'Party', 'Type', 'Amount'],
      ['01/11/2026', 'Annai Stores', 'Advance received', '20,000'],
      ['02/11/2026', 'Ramco Cotton', 'Advance paid', '50,000'],
      ['03/11/2026', 'Somebody', '', '1,000'],
    ], 'advances');
    expect(r.records.map((x) => [x.party, x.side, x.advance])).toEqual([['Annai Stores', 'customer', true], ['Ramco Cotton', 'supplier', true], ['Somebody', null, true]]);
    expect(r.records[2]!.missing).toEqual(['whether it was received from a customer or paid to a supplier']);
  });

  it('says which columns it needs when the heading row is not there', () => {
    expect(readPaymentRecords([['a', 'b']], 'supplier_payments').missing).toMatch(/Date, Party/);
  });
});
