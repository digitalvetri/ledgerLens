import { describe, expect, it } from 'vitest';
import { documentEntry, needsReview, sameInvoice, splitByHead } from './document-entries';
import type { InvoiceRaw } from './invoice-rows';

const client = { name: 'Lens Enterprises', gstin: '33AAACL1234F1Z5' };
const inv = (o: Partial<InvoiceRaw> = {}): InvoiceRaw => ({
  seller_name: 'Lens Enterprises', seller_gstin: '33AAACL1234F1Z5', buyer_name: 'Kumar Yarns', buyer_gstin: '33AAKFK5678G1Z2',
  invoice_no: 'LE/101', invoice_date: '04/11/2026', hsn: '5205', description: 'Cotton yarn', taxable_value: '10,000.00',
  cgst: '900.00', sgst: '900.00', igst: '', cess: '', round_off: '', total: '11,800.00', is_credit_or_debit_note: false, ...o,
});
const swap = (o: Partial<InvoiceRaw> = {}) => inv({ seller_name: 'Ravi Traders', seller_gstin: '33AAAFR1111A1Z1', buyer_name: 'Lens Enterprises', buyer_gstin: '33AAACL1234F1Z5', ...o });

describe('invoice → Ledger entry', () => {
  it('issued by the client = sale to the buyer; received = purchase from the seller', () => {
    const s = documentEntry(inv(), 'purchase_bill', client); // GSTIN beats the sorted type
    expect(s).toMatchObject({ kind: 'sale', direction: 'inflow', partyName: 'Kumar Yarns', billNo: 'LE/101', amountPaise: 1_180_000, taxablePaise: 1_000_000, cgstPaise: 90_000, sgstPaise: 90_000, flags: [] });
    expect(s.txnAt!.toISOString().slice(0, 10)).toBe('2026-11-04');
    expect(documentEntry(swap(), 'sales_invoice', client)).toMatchObject({ kind: 'purchase', direction: 'outflow', partyName: 'Ravi Traders', flags: [] });
  });

  it('reads how the bill was paid from what it prints; credit terms or nothing printed → null', () => {
    expect(documentEntry(inv({ payment_printed: 'CASH | PAID - CASH | Cash Memo' }), 'sales_invoice', client).payMode).toBe('cash');
    expect(documentEntry(inv({ buyer_name: 'Walk-in Customer (Cash Sale)', buyer_gstin: '' }), 'sales_invoice', client).payMode).toBe('cash');
    expect(documentEntry(swap({ payment_printed: 'Paid by GPay' }), 'purchase_bill', client).payMode).toBe('upi');
    expect(documentEntry(inv({ payment_printed: 'Credit 30 days' }), 'sales_invoice', client).payMode).toBeNull();
    expect(documentEntry(inv(), 'sales_invoice', client).payMode).toBeNull(); // older readings have no payment_printed
  });

  it('credit / debit notes go the right way', () => {
    expect(documentEntry(inv({ is_credit_or_debit_note: true }), 'credit_note', client).kind).toBe('sale_return');
    expect(documentEntry(swap({ is_credit_or_debit_note: true }), 'credit_note', client).kind).toBe('purchase_return');
    expect(documentEntry(inv({ is_credit_or_debit_note: true }), 'debit_note', client).kind).toBe('purchase_return');
  });

  it('fixed asset bill is a purchase to Fixed Assets; expense bill is an expense', () => {
    expect(documentEntry(swap(), 'fixed_asset_bill', client)).toMatchObject({ kind: 'purchase', asset: true });
    expect(documentEntry(swap(), 'expense_bill', client)).toMatchObject({ kind: 'expense', direction: 'outflow' });
  });

  it('checks: totals, GST split, GSTIN, missing fields; unclear side → Review', () => {
    const bad = documentEntry(inv({ total: '12,500.00', sgst: '800.00', buyer_gstin: '33ABC', invoice_no: '' }), 'sales_invoice', client);
    expect(bad.flags).toEqual(expect.arrayContaining(['INVOICE_TAX_MISMATCH', 'GST_SPLIT', 'GSTIN_FORMAT', 'INVOICE_NO_MISSING']));
    expect(needsReview(bad)).toBe(true);
    const unclear = documentEntry(inv({ seller_name: 'Someone', seller_gstin: '', buyer_gstin: '' }), 'sales_invoice', { name: 'Lens Enterprises' });
    expect(unclear.flags).toContain('INVOICE_SIDE_UNCLEAR');
    expect(needsReview(documentEntry(inv({ invoice_date: '' }), 'sales_invoice', client))).toBe(true);
    expect(needsReview(documentEntry(inv({ round_off: '0.40', total: '11,800.40' }), 'sales_invoice', client))).toBe(false);
  });

  it('the same invoice is spotted however it arrived', () => {
    const e = documentEntry(inv(), 'sales_invoice', client);
    expect(sameInvoice(e, { billKind: 'sale', billNo: 'le-101', amountPaise: 1_180_000, partyName: 'KUMAR YARNS PVT LTD' })).toBe(true);
    expect(sameInvoice(e, { billKind: 'sale', billNo: 'LE/102', amountPaise: 1_180_000, partyName: 'Kumar Yarns' })).toBe(false);
    expect(sameInvoice(e, { billKind: 'purchase', billNo: 'LE/101', amountPaise: 1_180_000, partyName: 'Kumar Yarns' })).toBe(false);
  });
});

describe('handwritten bills, slips and expense notes', () => {
  const blank = { seller_name: '', seller_gstin: '', buyer_name: '', buyer_gstin: '', invoice_no: '', invoice_date: '', hsn: '', cgst: '', sgst: '', igst: '', taxable_value: '' };
  const slip = (o: Partial<InvoiceRaw> = {}) => inv({ ...blank, handwritten: true, ...o });
  const received = new Date('2026-11-05T09:00:00Z');

  it('always waits in Review, even when every detail is written', () => {
    const e = documentEntry(swap({ handwritten: true }), 'purchase_bill', client);
    expect(e.flags).toContain('HANDWRITTEN');
    expect(needsReview(e)).toBe(true);
    // the same bill printed goes straight to the Ledger
    expect(needsReview(documentEntry(swap(), 'purchase_bill', client))).toBe(false);
  });

  it('a nameless, dateless expense note → cash, the day it was received, no noise flags', () => {
    const e = documentEntry(
      slip({ description: 'tea auto petrol', total: '700', lines: [{ item: 'Tea', amount: '120' }, { item: 'Auto', amount: '80' }, { item: 'Petrol', amount: '500' }] }),
      'expense_bill', client, { receivedAt: received },
    );
    expect(e.kind).toBe('expense');
    expect(e.payMode).toBe('cash');
    expect(e.txnAt).toEqual(received);
    expect(e.description).toBe('Tea 120 · Auto 80 · Petrol 500');
    expect([...e.flags].sort()).toEqual(['DATE_MISSING', 'HANDWRITTEN']);
  });

  it('a nameless purchase slip → Purchases paid in cash; no bill-number / party / side flags', () => {
    const e = documentEntry(slip({ description: 'buttons thread zip', total: '800', lines: [{ item: 'Buttons', amount: '400' }, { item: 'Thread', amount: '250' }, { item: 'Zip', amount: '150' }] }), 'purchase_bill', client);
    expect(e.kind).toBe('purchase');
    expect(e.payMode).toBe('cash');
    expect(e.partyName).toBeNull();
    expect(e.flags).not.toContain('INVOICE_NO_MISSING');
    expect(e.flags).not.toContain('PARTY_MISSING');
    expect(e.flags).not.toContain('INVOICE_SIDE_UNCLEAR');
  });

  it('a shop slip naming the shop and nothing about payment stays on the shop; "credit" written also stays on it; "Paid" → cash', () => {
    expect(documentEntry(slip({ seller_name: 'Sri Lakshmi Stores', total: '800' }), 'purchase_bill', client).payMode).toBeNull();
    expect(documentEntry(slip({ total: '800', payment_printed: 'Credit 30 days' }), 'expense_bill', client).payMode).toBeNull();
    expect(documentEntry(slip({ seller_name: 'Sri Lakshmi Stores', total: '800', payment_printed: 'Paid' }), 'purchase_bill', client).payMode).toBe('cash');
    expect(documentEntry(slip({ seller_name: 'Sri Lakshmi Stores', total: '800', payment_printed: 'Paid 500 | Balance due 300' }), 'purchase_bill', client).payMode).toBeNull();
    expect(documentEntry(slip({ seller_name: 'Sri Lakshmi Stores', total: '800', payment_printed: 'Cash' }), 'purchase_bill', client).payMode).toBe('cash');
  });

  it('a credit purchase slip with no shop name needs a name', () => {
    expect(documentEntry(slip({ total: '800', payment_printed: 'Balance due' }), 'purchase_bill', client).flags).toContain('PARTY_MISSING');
  });

  it('lines that do not add up to the total are flagged', () => {
    const e = documentEntry(slip({ total: '900', lines: [{ item: 'Tea', amount: '120' }, { item: 'Auto', amount: '80' }] }), 'expense_bill', client);
    expect(e.flags).toContain('LINES_NOT_TOTAL');
  });

  it('cash above ₹10,000 gets a 40A(3) warning (a warning only)', () => {
    const e = documentEntry(slip({ total: '12,500' }), 'purchase_bill', client);
    expect(e.flags).toContain('CASH_OVER_LIMIT');
    expect(documentEntry(inv({ total: '12,500', payment_printed: 'Cash' }), 'sales_invoice', client).flags).not.toContain('CASH_OVER_LIMIT');
  });

  it('an expense note is split by head when its lines add up', () => {
    const raw = slip({ total: '700', lines: [{ item: 'Tea', amount: '120' }, { item: 'Auto', amount: '80' }, { item: 'Petrol', amount: '500' }, { item: 'Coffee', amount: '0' }] });
    expect(splitByHead(documentEntry(raw, 'expense_bill', client), raw)).toHaveLength(1); // a 0 line: left whole for a person
    const ok = slip({ total: '760', lines: [{ item: 'Tea', amount: '120' }, { item: 'Auto', amount: '80' }, { item: 'Petrol', amount: '500' }, { item: 'Coffee', amount: '60' }] });
    const parts = splitByHead(documentEntry(ok, 'expense_bill', client), ok);
    expect(parts.map((p) => [p.description, p.amountPaise])).toEqual([['Tea 120 · Coffee 60', 18_000], ['Auto 80', 8_000], ['Petrol 500', 50_000]]);
    expect(parts.every((p) => p.payMode === 'cash' && p.flags.includes('HANDWRITTEN'))).toBe(true);
  });

  it('is not split: a purchase slip, a printed bill, or lines that do not add up', () => {
    const lines = [{ item: 'Tea', amount: '120' }, { item: 'Petrol', amount: '500' }];
    const p = slip({ total: '620', lines });
    expect(splitByHead(documentEntry(p, 'purchase_bill', client), p)).toHaveLength(1);
    const printed = inv({ ...blank, total: '620', lines });
    expect(splitByHead(documentEntry(printed, 'expense_bill', client), printed)).toHaveLength(1);
    const off = slip({ total: '700', lines });
    expect(splitByHead(documentEntry(off, 'expense_bill', client), off)).toHaveLength(1);
  });

  it('a printed bill keeps the old rules (no date → Review, nothing printed → not cash)', () => {
    const e = documentEntry(inv({ ...blank, total: '500' }), 'expense_bill', client, { receivedAt: received });
    expect(e.txnAt).toBeNull();
    expect(e.payMode).toBeNull();
    expect(e.flags).not.toContain('HANDWRITTEN');
  });
});

describe('readable vs unreadable', () => {
  const client = { name: 'Lens Enterprises', gstin: '33AAACL1234F1Z5' };
  it('a clear printed invoice from an unknown supplier goes straight in (no Review)', () => {
    const e = documentEntry(inv({ seller_name: 'Brand New Supplier', seller_gstin: '33AABCN9999N1Z1', buyer_name: 'Lens Enterprises', buyer_gstin: '33AAACL1234F1Z5' }), 'purchase_bill', client);
    expect(needsReview(e)).toBe(false);
  });
  it('a printed invoice whose total is blurred asks for a clearer copy; an illegible note line does not', () => {
    const blurred = documentEntry(inv({ unreadable: ['total'] }), 'sales_invoice', client);
    expect(blurred.flags).toContain('UNREADABLE_PART');
    expect(documentEntry(inv({ unreadable: ['terms and conditions'] }), 'sales_invoice', client).flags).not.toContain('UNREADABLE_PART');
  });
});

describe('GST type, calculations and printed totals', () => {
  // Seller = the client (TN, 33). Buyer in Karnataka (29) → IGST; buyer in TN → CGST + SGST.
  const sale = (o: Partial<InvoiceRaw>) => documentEntry(inv({ seller_name: 'Lens Enterprises', seller_gstin: client.gstin, buyer_name: 'Kaveri Traders', ...o }), 'sales_invoice', client);
  it('CGST + SGST to another state is held for correction (GST_TYPE_WRONG); IGST there is right', () => {
    expect(sale({ buyer_gstin: '29AABCK2222B1Z6', cgst: '900', sgst: '900', igst: '' }).flags).toContain('GST_TYPE_WRONG');
    expect(sale({ buyer_gstin: '29AABCK2222B1Z6', cgst: '', sgst: '', igst: '1,800' }).flags).not.toContain('GST_TYPE_WRONG');
  });
  it('the printed place of supply decides over the buyer GSTIN; reverse charge is exempt', () => {
    expect(sale({ buyer_gstin: '29AABCK2222B1Z6', place_of_supply: '33-Tamil Nadu', cgst: '900', sgst: '900', igst: '' }).flags).not.toContain('GST_TYPE_WRONG');
    expect(sale({ buyer_gstin: '33AAKFK5678G1Z2', cgst: '', sgst: '', igst: '1,800' }).flags).toContain('GST_TYPE_WRONG');
    expect(sale({ buyer_gstin: '33AAKFK5678G1Z2', cgst: '', sgst: '', igst: '1,800', reverse_charge: true }).flags).not.toContain('GST_TYPE_WRONG');
  });
  it('items before a discount and freight still agree with the taxable value', () => {
    const e = sale({ buyer_gstin: '33AAKFK5678G1Z2', lines: [{ item: 'Yarn', amount: '10,500' }], discount: '1,000', other_charges: '500', taxable_value: '10,000.00', total: '11,800.00' });
    expect(e.flags).not.toContain('LINES_NOT_TOTAL');
    expect(e.flags).not.toContain('INVOICE_TAX_MISMATCH');
  });
  it('a thermal bill with GST-inclusive items agrees with its total', () => {
    const e = sale({ buyer_gstin: '33AAKFK5678G1Z2', lines: [{ item: 'Tea', amount: '590' }, { item: 'Snacks', amount: '590' }], taxable_value: '1,000.00', cgst: '90', sgst: '90', total: '1,180.00', tax_inclusive: true });
    expect(e.flags).not.toContain('LINES_NOT_TOTAL');
  });
  it('items that really do not add up are still caught', () => {
    expect(sale({ buyer_gstin: '33AAKFK5678G1Z2', lines: [{ item: 'Yarn', amount: '7,000' }] }).flags).toContain('LINES_NOT_TOTAL');
  });
  it('freight printed outside the taxable value is not a tax mismatch; an unexplained gap is', () => {
    expect(sale({ buyer_gstin: '33AAKFK5678G1Z2', other_charges: '250', total: '12,050.00' }).flags).not.toContain('INVOICE_TAX_MISMATCH');
    expect(sale({ buyer_gstin: '33AAKFK5678G1Z2', total: '12,050.00' }).flags).toContain('INVOICE_TAX_MISMATCH');
  });
  it('a total the reader could not see goes to Recheck, never posted as printed', () => {
    expect(sale({ buyer_gstin: '33AAKFK5678G1Z2', total_printed: false }).flags).toContain('BILL_TOTAL_MISSING');
  });
  it('a credit note printed in minus figures is read as its amounts', () => {
    const e = documentEntry(inv({ seller_name: 'Lens Enterprises', seller_gstin: client.gstin, buyer_name: 'Kaveri Traders', buyer_gstin: '33AAKFK5678G1Z2', taxable_value: '-1,000.00', cgst: '-90', sgst: '-90', total: '-1,180.00', is_credit_or_debit_note: true }), 'credit_note', client);
    expect(e).toMatchObject({ kind: 'sale_return', amountPaise: 118_000 });
    expect(e.flags).not.toContain('BILL_TOTAL_MISSING');
    expect(e.flags).not.toContain('INVOICE_TAX_MISMATCH');
  });
});

describe('stage 3: notes keep their printed type; an undated printed invoice is held for correction', () => {
  it('a supplier’s credit note made out to the client is never flipped into a sale return', async () => {
    const { mirroredType } = await import('./documents');
    const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
    expect(mirroredType('credit_note', 'Lens Enterprises', client.name, same)).toBeNull();
    expect(mirroredType('debit_note', 'Lens Enterprises', client.name, same)).toBeNull();
    expect(mirroredType('sales_invoice', 'Lens Enterprises', client.name, same)).toBe('purchase_bill');
    expect(documentEntry(swap({ is_credit_or_debit_note: true }), 'credit_note', client).kind).toBe('purchase_return');
  });

  it('no printed date: held with INVOICE_DATE_MISSING (correction, not Review), never dated by arrival', async () => {
    const { holdKind } = await import('./validate');
    const e = documentEntry(inv({ invoice_date: '' }), 'sales_invoice', client, { receivedAt: new Date('2026-11-30T10:00:00Z') });
    expect(e.txnAt).toBeNull();
    expect(e.flags).toContain('INVOICE_DATE_MISSING');
    expect(needsReview(e)).toBe(true);
    expect(holdKind(e.flags)).toBe('correction');
  });
});

describe('value sources', () => {
  it('printed values are marked printed; a total the reader says is not printed is inferred', () => {
    expect(documentEntry(inv(), 'sales_invoice', client).sources).toMatchObject({ amount: 'printed', date: 'printed', tax: 'printed', party: 'printed' });
    expect(documentEntry(inv({ total_printed: false }), 'sales_invoice', client).sources.amount).toBe('inferred');
  });
});

describe('credit / debit notes: meaning from the note, original invoice kept', () => {
  it('a debit note for goods returned is a purchase return; it keeps the original invoice it names', () => {
    const e = documentEntry(inv({ is_credit_or_debit_note: true, note_reason: 'Goods returned - damaged', original_invoice_no: 'KY/55' }), 'debit_note', client);
    expect(e.kind).toBe('purchase_return');
    expect(e.originalBillNo).toBe('KY/55');
    expect(e.flags).not.toContain('NOTE_MEANING_UNCLEAR');
  });
  it('a supplier debit note for a rate difference is a supplementary purchase', () => {
    expect(documentEntry(swap({ is_credit_or_debit_note: true, note_reason: 'Rate difference' }), 'debit_note', client).kind).toBe('purchase');
  });
  it('a debit note that does not say what it is for is held for clarification (never assumed)', () => {
    expect(documentEntry(inv({ is_credit_or_debit_note: true }), 'debit_note', client).flags).toContain('NOTE_MEANING_UNCLEAR');
    expect(documentEntry(inv({ is_credit_or_debit_note: true, note_reason: 'Rate difference' }), 'debit_note', client).flags).toContain('NOTE_MEANING_UNCLEAR');
  });
  it('an invoice has no original invoice', () => {
    expect(documentEntry(inv({ original_invoice_no: 'X' }), 'sales_invoice', client).originalBillNo).toBeNull();
  });
});

describe('expense bill GST: input credit only with tax-invoice evidence', () => {
  const shop = { seller_name: 'Sri Printers', seller_gstin: '33AAAFS2222B1Z9', buyer_name: 'Lens Enterprises', buyer_gstin: '33AAACL1234F1Z5' };
  it('made out to the client (its GSTIN) by a GST supplier → evidence', () => {
    expect(documentEntry(inv(shop), 'expense_bill', client).itcEvidence).toBe(true);
  });
  it('no client GSTIN on the bill → no evidence', () => {
    expect(documentEntry(inv({ ...shop, buyer_gstin: '' }), 'expense_bill', client).itcEvidence).toBe(false);
  });
});

describe('debit notes — what they mean follows from who they are with (Digital Vetri run, 2026-12-10)', () => {
  const ours = (o: Partial<InvoiceRaw>) => inv({ is_credit_or_debit_note: true, invoice_no: 'DV/DN/001', ...o }); // issued by the client
  const role = (r: 'customer' | 'supplier' | null) => ({ partyRole: () => r });
  it('the client\'s debit note to a customer is an extra charge: a supplementary sale, even with no reason printed', () => {
    const e = documentEntry(ours({ buyer_name: 'Kerala Coir Exports', note_reason: '' }), 'debit_note', client, role('customer'));
    expect(e.kind).toBe('sale');
    expect(e.flags).not.toContain('NOTE_MEANING_UNCLEAR');
  });
  it('the client\'s debit note to a supplier ("dead on arrival", "Price diference") is a purchase return', () => {
    for (const why of ['dead on arrival', 'Price diference: monitor rate agreed ₹9,000 (4 nos × ₹500)']) {
      const e = documentEntry(ours({ buyer_name: 'Delhi Digital Distributors', note_reason: why }), 'debit_note', client, role('supplier'));
      expect(e.kind).toBe('purchase_return');
      expect(e.flags).not.toContain('NOTE_MEANING_UNCLEAR');
    }
  });
  it('with the party unknown to the Ledger, the note\'s own words decide: a return is read from "dead on arrival"', () => {
    expect(documentEntry(ours({ buyer_name: 'New Party', note_reason: 'dead on arrival' }), 'debit_note', client, role(null)).flags).not.toContain('NOTE_MEANING_UNCLEAR');
  });
  it('party unknown and no reason: still asked, never assumed', () => {
    expect(documentEntry(ours({ buyer_name: 'New Party', note_reason: '' }), 'debit_note', client, role(null)).flags).toContain('NOTE_MEANING_UNCLEAR');
  });
  it('a supplier\'s debit note to the client for a price difference is an extra purchase', () => {
    const e = documentEntry(swap({ is_credit_or_debit_note: true, invoice_no: 'RT/DN/9', note_reason: 'rate difference' }), 'debit_note', client, role('supplier'));
    expect(e.kind).toBe('purchase');
  });
});
