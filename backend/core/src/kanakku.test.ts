import { describe, expect, it } from 'vitest';
import { expenseEntry, kanakkuHash, kanakkuYearStart, parseKanakku, paymentEntry, type KanakkuExpense, type KanakkuPayment } from './kanakku';

const pay = (over: object = {}) => ({ type: 'payment', id: '1', updatedAt: 'x', date: '2026-12-12', amountPaise: 100, method: 'upi', reference: null, note: null, receiptNumber: 'R1', customer: { id: '7', name: 'Ramesh', company: null, phone: null, gstin: null, state: null }, document: { type: 'invoice', id: '5', number: 'INV-1', status: 'issued' }, ...over });
const read = <T,>(x: unknown) => (parseKanakku(x) as unknown as { record: T }).record;

describe('Kanakku records', () => {
  it('leaves out what it does not know, and says what it cannot read', () => {
    expect(parseKanakku({ type: 'lead', id: '1' })).toEqual({ unknown: true });
    expect(parseKanakku(null)).toEqual({ unknown: true });
    expect(parseKanakku({ type: 'constructor' })).toEqual({ unknown: true });
    expect(parseKanakku(pay({ amountPaise: 1.5 }))).toEqual({ bad: { type: 'payment', id: '1' } });
  });
  it('a new field or a new time is not a change; a new amount is', () => {
    const h = (o: object) => kanakkuHash(read(pay(o)));
    expect(h({ updatedAt: 'later', extra: 1 })).toBe(h({}));
    expect(h({ amountPaise: 101 })).not.toBe(h({}));
  });
  it('pay modes and references', () => {
    const e = (o: object) => paymentEntry(read<KanakkuPayment>(pay(o)));
    expect(['cash', 'cheque', 'card', 'gpay', 'paytm', 'rtgs', 'other'].map((method) => e({ method }).payMode)).toEqual(['cash', 'cheque', 'card', 'upi', 'upi', 'bank_transfer', 'unknown']);
    expect(e({ reference: '634512345678' })).toMatchObject({ utr: '634512345678', remarks: null });
    expect(e({ reference: 'paid at shop' })).toMatchObject({ utr: null, remarks: 'Reference paid at shop' });
    expect(e({ document: { type: 'quotation', id: '2', number: 'Q', status: 'issued' } })).toMatchObject({ category: 'customer_advance', billNo: null });
  });
  it('GST on an expense is noted, never claimed; goods are left to the purchase rules', () => {
    const x = (o: object) => expenseEntry(read<KanakkuExpense>({ type: 'expense', id: '9', date: '2026-12-11', amountPaise: 11800, gstPaise: 1800, category: 'rent', categoryName: 'Rent', paidTo: null, method: 'cash', note: null, billFileId: null, ...o }));
    expect(x({})).toMatchObject({ billKind: 'expense', billTax: null, purpose: 'Rent', remarks: 'GST ₹18.00 included' });
    expect(x({ category: 'materials', categoryName: 'Materials and stock' })).toMatchObject({ billKind: null, words: expect.stringMatching(/^Purchased/) });
  });
  it('the financial year in India', () => {
    expect(kanakkuYearStart(new Date('2026-12-31T10:00:00Z'))).toBe('2026-04-01');
    expect(kanakkuYearStart(new Date('2027-03-31T18:29:00Z'))).toBe('2026-04-01');
    expect(kanakkuYearStart(new Date('2027-03-31T18:31:00Z'))).toBe('2027-04-01');
  });
});
