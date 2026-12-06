import { describe, expect, it } from 'vitest';
import { billSchema, extractionSchema, notPaymentRaw, RECORD_UPI_TOOL, type BillRaw } from './schema';
import { billOverallConfidence, businessNameMatches, normalizeBill } from './bill';
import { goodRaw } from '../testutil';

const messageTs = new Date('2026-10-28T05:14:00Z'); // 10:44 IST
const tz = 'Asia/Kolkata';
const bill = (over: Partial<BillRaw> = {}): BillRaw =>
  billSchema.parse({
    merchant_name: 'Sri Murugan Hardware',
    merchant_gstin: '33ABCDE1234F1Z5',
    bill_no: 'SMH/2231',
    bill_date: '27/10/2026',
    total_amount: '1,180.00',
    totals_seen: ['1,000.00', '1,180.00'],
    pay_mode_printed: 'cash',
    card_last4: null,
    upi_ref: null,
    ...over,
  })!;

describe('extractionSchema — document_type', () => {
  it('defaults to payment_screenshot for old payloads', () => {
    const r = extractionSchema.parse(goodRaw());
    expect(r.document_type).toBe('payment_screenshot');
    expect(r.is_payment_screenshot).toBe(true);
    expect(r.bill).toBeNull();
  });
  it('is_payment_screenshot=false without document_type → other', () => {
    const r = extractionSchema.parse({ ...goodRaw(), is_payment_screenshot: false });
    expect(r.document_type).toBe('other');
    expect(r.is_payment_screenshot).toBe(false);
  });
  it('document_type wins and is_payment_screenshot is coerced to match', () => {
    const b = extractionSchema.parse({ ...goodRaw(), is_payment_screenshot: true, document_type: 'bill', bill: bill() });
    expect(b.is_payment_screenshot).toBe(false);
    expect(b.bill?.total_amount).toBe('1,180.00');
    const p = extractionSchema.parse({ ...goodRaw(), is_payment_screenshot: false, document_type: 'payment_screenshot' });
    expect(p.is_payment_screenshot).toBe(true);
    expect(extractionSchema.parse({ ...goodRaw(), document_type: 'bank_statement' }).is_payment_screenshot).toBe(false);
  });
  it('unknown document_type falls back like a missing one', () => {
    expect(extractionSchema.parse({ ...goodRaw(), document_type: 'receipt' }).document_type).toBe('payment_screenshot');
  });
  it('bill fields are lenient: blanks → null, empty totals dropped, unknown pay mode → null', () => {
    const b = billSchema.parse({ merchant_name: '  ', totals_seen: ['', ' 50 ', null], pay_mode_printed: 'gpay' });
    expect(b).toMatchObject({ merchant_name: null, totals_seen: ['50'], pay_mode_printed: null, bill_no: null });
  });
  it('notPaymentRaw is document_type other', () => {
    expect(notPaymentRaw()).toMatchObject({ document_type: 'other', is_payment_screenshot: false, bill: null });
  });
  it('tool keeps its name and requires document_type + bill', () => {
    expect(RECORD_UPI_TOOL.name).toBe('record_upi_transaction');
    expect(RECORD_UPI_TOOL.input_schema.required).toEqual(expect.arrayContaining(['document_type', 'bill', 'is_payment_screenshot']));
    expect(RECORD_UPI_TOOL.input_schema.properties.document_type.enum).toEqual(['payment_screenshot', 'bill', 'bank_statement', 'order', 'other']);
  });
});

describe('businessNameMatches', () => {
  it.each([
    ['Ravi Textiles Pvt. Ltd.', 'RAVI TEXTILES', true],
    ['M/s. Ravi Textiles', 'Ravi Textiles Private Limited', true],
    ['Kumar & Co', 'Kumar and Company', true],
    ['Sri Ravi Textiles', 'Ravi Textiles', true],
    ['RaviTextiles', 'Ravi Textiles', true],
    ['Ravi Stores', 'Ravi Textiles', false],
    ['Kumar Yarns', 'Ravi Textiles', false],
    ['Traders & Co', 'Traders and Co', true],
    ['Ravi Textiles', null, false],
  ])('%s vs %s → %s', (a, b, want) => expect(businessNameMatches(a, b)).toBe(want));
});

describe('normalizeBill', () => {
  it('parses total, date, merchant, pay mode in code', () => {
    const n = normalizeBill(bill(), { messageTs, tz });
    expect(n).toMatchObject({
      amountPaise: 118000, dateFromMessage: false, partyName: 'Sri Murugan Hardware', merchantGstin: '33ABCDE1234F1Z5',
      billNo: 'SMH/2231', payMode: 'cash', cardLast4: null, utr: null, totalsSeenPaise: [100000, 118000], multiTotal: false,
      direction: 'outflow',
    });
    expect(n.txnAt?.toISOString()).toBe('2026-10-26T18:30:00.000Z');
  });
  it('missing / unreadable bill date → message time, flagged', () => {
    const n = normalizeBill(bill({ bill_date: 'smudged' }), { messageTs, tz });
    expect(n.dateFromMessage).toBe(true);
    expect(n.txnAt).toEqual(messageTs);
  });
  it('client own sales invoice → inflow', () => {
    expect(normalizeBill(bill({ merchant_name: 'SRI MURUGAN HARDWARE & CO' }), { messageTs, tz, clientName: 'Sri Murugan Hardware' }).direction).toBe('inflow');
    expect(normalizeBill(bill(), { messageTs, tz, clientName: 'Kumar Yarns' }).direction).toBe('outflow');
  });
  it('upi_ref → utr only when a valid 12-digit UTR; card last 4 digits', () => {
    expect(normalizeBill(bill({ upi_ref: '3301 9876 5432', pay_mode_printed: 'upi' }), { messageTs, tz }).utr).toBe('330198765432');
    expect(normalizeBill(bill({ upi_ref: '12345' }), { messageTs, tz }).utr).toBeNull();
    expect(normalizeBill(bill({ card_last4: 'XXXX XXXX XXXX 4321', pay_mode_printed: 'card' }), { messageTs, tz }).cardLast4).toBe('4321');
    expect(normalizeBill(bill({ card_last4: '43' }), { messageTs, tz }).cardLast4).toBeNull();
  });
  it('no pay mode printed → unknown', () => expect(normalizeBill(bill({ pay_mode_printed: null }), { messageTs, tz }).payMode).toBe('unknown'));
  describe('multiTotal', () => {
    it('total among ≥2 distinct totals → not multi', () => expect(normalizeBill(bill(), { messageTs, tz }).multiTotal).toBe(false));
    it('no total + ≥2 distinct totals → multi, amount null', () => {
      const n = normalizeBill(bill({ total_amount: null, totals_seen: ['1,000.00', '1,180.00'] }), { messageTs, tz });
      expect(n.multiTotal).toBe(true);
      expect(n.amountPaise).toBeNull();
    });
    it('total not among ≥2 distinct totals → multi (amount kept)', () => {
      const n = normalizeBill(bill({ total_amount: '1,200', totals_seen: ['1,000.00', '1,180.00'] }), { messageTs, tz });
      expect(n.multiTotal).toBe(true);
      expect(n.amountPaise).toBe(120000);
    });
    it('duplicates are one distinct value', () => {
      const n = normalizeBill(bill({ total_amount: null, totals_seen: ['1,180.00', '₹1180', 'Rs. 1,180/-'] }), { messageTs, tz });
      expect(n.multiTotal).toBe(false);
      expect(n.totalsSeenPaise).toEqual([118000]);
      expect(n.amountPaise).toBe(118000); // the single total seen
    });
    it('total with a single other total not matching → not multi (only 1 distinct)', () => {
      expect(normalizeBill(bill({ total_amount: '500', totals_seen: ['1,180.00'] }), { messageTs, tz }).multiTotal).toBe(false);
    });
  });
  it('null bill → nothing read', () => {
    const n = normalizeBill(null, { messageTs, tz });
    expect(n).toMatchObject({ amountPaise: null, dateFromMessage: true, partyName: null, payMode: 'unknown', multiTotal: false });
  });
  it('billOverallConfidence: weakest of total and (read) date', () => {
    const n = normalizeBill(bill(), { messageTs, tz });
    expect(billOverallConfidence(n, { amount: 0.95, txn_datetime: 0.9 })).toBe(0.9);
    expect(billOverallConfidence(normalizeBill(bill({ bill_date: null }), { messageTs, tz }), { amount: 0.95, txn_datetime: 0 })).toBe(0.95);
  });
});

describe('sale or purchase of the client (bill.ts)', () => {
  const ctx = { messageTs: new Date('2026-11-12T06:00:00Z'), tz: 'Asia/Kolkata', clientName: 'Lens', clientGstin: '33AABFL4821K1Z7' };
  const raw = (b: Record<string, string | null>) =>
    ({ merchant_name: null, merchant_gstin: null, buyer_name: null, buyer_gstin: null, taxable_value: null, cgst: null, sgst: null, igst: null, bill_no: 'X', bill_date: '01/11/2026', total_amount: '11,800.00', totals_seen: [], pay_mode_printed: null, card_last4: null, upi_ref: null, ...b }) as never;

  it('the client is the seller: a sale, the party is the buyer, money in, GST read', () => {
    const b = normalizeBill(raw({ merchant_name: 'LENS ENTERPRISES', merchant_gstin: '33AABFL4821K1Z7', buyer_name: 'Kumar Yarns', buyer_gstin: '33AAKFK7731M1Z2', taxable_value: '10,000.00', cgst: '900.00', sgst: '900.00' }), ctx);
    expect(b).toMatchObject({ billKind: 'sale', direction: 'inflow', partyName: 'Kumar Yarns', partyGstin: '33AAKFK7731M1Z2', taxablePaise: 1_000_000, cgstPaise: 90_000, sgstPaise: 90_000, igstPaise: null });
  });

  it('the client is the buyer: a purchase, the party is the seller, money out', () => {
    const b = normalizeBill(raw({ merchant_name: 'RAJ PACKAGING INDUSTRIES', merchant_gstin: '07AAGFR6604N1ZB', buyer_name: 'Lens Enterprises', buyer_gstin: '33AABFL4821K1Z7', taxable_value: '15,000.00', igst: '1,800.00', total_amount: '16,800.00' }), ctx);
    expect(b).toMatchObject({ billKind: 'purchase', direction: 'outflow', partyName: 'RAJ PACKAGING INDUSTRIES', partyGstin: '07AAGFR6604N1ZB', igstPaise: 180_000 });
  });

  it('GSTIN decides over a look-alike name; no GSTIN on file → the name decides', () => {
    // Name looks like the client but the GSTIN is someone else's: not a sale.
    expect(normalizeBill(raw({ merchant_name: 'Lens Opticals', merchant_gstin: '33AAAAA1111A1Z1', buyer_name: 'Someone' }), ctx).billKind).toBe('expense');
    expect(normalizeBill(raw({ merchant_name: 'LENS ENTERPRISES', buyer_name: 'Kumar Yarns' }), { ...ctx, clientGstin: null }).billKind).toBe('sale');
  });

  it('a shop receipt not made out to the client stays an expense paid', () => {
    expect(normalizeBill(raw({ merchant_name: 'HP Petrol Bunk', total_amount: '500' }), ctx)).toMatchObject({ billKind: 'expense', direction: 'outflow', partyName: 'HP Petrol Bunk' });
  });
});

describe('normalizeBill — handwritten', () => {
  it('a handwritten expense slip with no payment written → cash; flagged for Review', async () => {
    const { validateBill } = await import('../validate');
    const n = normalizeBill(bill({ merchant_name: null, merchant_gstin: null, bill_no: null, pay_mode_printed: null, handwritten: true }), { messageTs, tz });
    expect(n.handwritten).toBe(true);
    expect(n.payMode).toBe('cash');
    expect(validateBill(n, { amount: 0.99, txn_datetime: 0.99 }, 0.99).critical).toContain('HANDWRITTEN');
  });
  it('printed, or a handwritten bill made out to the client by a named shop, keeps "unknown"', () => {
    expect(normalizeBill(bill({ pay_mode_printed: null }), { messageTs, tz }).payMode).toBe('unknown');
    const toClient = bill({ buyer_name: 'Lens Enterprises', pay_mode_printed: null, handwritten: true });
    expect(normalizeBill(toClient, { messageTs, tz, clientName: 'Lens Enterprises' }).payMode).toBe('unknown');
  });
  it('older readings without the field read as printed', () => {
    expect(bill().handwritten).toBe(false);
  });
  it('cash above ₹10,000 paid out → 40A(3) warning', async () => {
    const { validateBill } = await import('../validate');
    const n = normalizeBill(bill({ total_amount: '15,000', totals_seen: [] }), { messageTs, tz });
    expect(validateBill(n, { amount: 0.99, txn_datetime: 0.99 }, 0.99).warnings).toContain('CASH_OVER_LIMIT');
  });
});
