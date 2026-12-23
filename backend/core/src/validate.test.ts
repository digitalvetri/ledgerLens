import { describe, expect, it } from 'vitest';
import { extractionSchema } from './extraction/schema';
import { normalizeExtraction } from './extraction/normalize';
import { decideReview, describeFlag, FLAG_META, FLAGS, validate, validateBill } from './validate';
import { billSchema, type BillRaw } from './extraction/schema';
import { billOverallConfidence, normalizeBill } from './extraction/bill';
import { goodRaw } from './testutil';
import type { ExtractionInput } from './extraction/schema';

const messageTs = new Date('2026-10-28T05:14:00Z'); // 10:44 IST
const MAX = 10_00_000_00;
function run(over: Partial<ExtractionInput> = {}, max = MAX) {
  const raw = extractionSchema.parse(goodRaw(over));
  const n = normalizeExtraction(raw, { messageTs, tz: 'Asia/Kolkata' });
  return { n, v: validate(n, { messageTs, maxAmountPaise: max, issues: raw.issues }) };
}
const conf = (o: Record<string, number>) => ({ ...goodRaw().field_confidence, ...o });

describe('normalizeExtraction', () => {
  it('parses a clean screenshot in code', () => {
    const { n } = run();
    expect(n.amountPaise).toBe(320000);
    expect(n.utr).toBe('330198765432');
    expect(n.direction).toBe('outflow');
    expect(n.txnAt.toISOString()).toBe('2026-10-28T05:11:00.000Z');
    expect(n.txnAtFromMessage).toBe(false);
    expect(n.overallConfidence).toBe(0.97);
  });
  it('receiver perspective → inflow; unknown → unknown', () => {
    expect(run({ screenshot_perspective: 'receiver' }).n.direction).toBe('inflow');
    expect(run({ screenshot_perspective: 'unknown' }).n.direction).toBe('unknown');
  });
  it('spaced UTR is normalized', () => expect(run({ utr: '3301 9876 5432' }).n.utr).toBe('330198765432'));
  it('alphanumeric id in utr field moves to upiTxnId', () => {
    const { n } = run({ utr: 'T2610281041234567', upi_txn_id: null });
    expect(n.utr).toBeNull();
    expect(n.upiTxnId).toBe('T2610281041234567');
    expect(n.utrRaw).toBe('T2610281041234567');
  });
});

describe('validate — every rule code', () => {
  it('a bank transfer with the bank\'s own reference is not a wrong UTR; a UPI app\'s is', () => {
    const neft = { provider: 'bank_app' as const, utr: 'SBIN525123456789', upi_txn_id: null, payer: { name: 'A', vpa: null, account_masked: null, bank: 'SBI' }, payee: { name: 'B', vpa: null, account_masked: null, bank: 'HDFC Bank' } };
    const { n, v } = run(neft);
    expect(v.flags).toEqual([]);
    expect(n.upiTxnId).toBe('SBIN525123456789');
    expect(run({ ...neft, utr: '33019876543' }).v.flags).toContain(FLAGS.UTR_FORMAT);
    expect(run({ ...neft, provider: 'gpay' }).v.flags).toContain(FLAGS.UTR_FORMAT);
  });
  it('clean screenshot has no flags and auto-approves', () => {
    const { n, v } = run();
    expect(v.flags).toEqual([]);
    expect(decideReview({ critical: v.critical, overallConfidence: n.overallConfidence, threshold: 0.9 })).toBe('auto_approved');
  });
  const cases: [string, Partial<ExtractionInput>, string, number?][] = [
    ['AMOUNT_MISSING', { amount: null }, FLAGS.AMOUNT_MISSING],
    ['AMOUNT_MISSING unparseable', { amount: '₹3,2OO' }, FLAGS.AMOUNT_MISSING],
    ['AMOUNT_RANGE zero', { amount: '0.00' }, FLAGS.AMOUNT_RANGE],
    ['AMOUNT_RANGE over max', { amount: '₹10,00,000.01' }, FLAGS.AMOUNT_RANGE],
    ['AMOUNT_RANGE custom max', { amount: '₹6,000' }, FLAGS.AMOUNT_RANGE, 5000_00],
    ['UTR_FORMAT 11 digits', { utr: '33019876543' }, FLAGS.UTR_FORMAT],
    ['UTR_MISSING', { utr: null, upi_txn_id: null }, FLAGS.UTR_MISSING],
    ['DATE_FUTURE', { txn_datetime: '28 Oct 2026, 11:30 am' }, FLAGS.DATE_FUTURE],
    ['DATE_STALE', { txn_datetime: '01 Sep 2026, 10:00 am' }, FLAGS.DATE_STALE],
    ['DATE_MISSING', { txn_datetime: null }, FLAGS.DATE_MISSING],
    ['DATE_MISSING unparseable', { txn_datetime: 'yesterday' }, FLAGS.DATE_MISSING],
    ['STATUS_NOT_SUCCESS pending', { txn_status: 'pending' }, FLAGS.STATUS_NOT_SUCCESS],
    ['STATUS_NOT_SUCCESS failed', { txn_status: 'failed' }, FLAGS.STATUS_NOT_SUCCESS],
    ['LOW_CONF_FIELD amount', { field_confidence: conf({ amount: 0.6 }) }, FLAGS.LOW_CONF_FIELD],
    ['LOW_CONF_FIELD utr', { field_confidence: conf({ utr: 0.71 }) }, FLAGS.LOW_CONF_FIELD],
    ['VPA_FORMAT payee', { payee: { name: 'X', vpa: 'kumar yarns@icici', account_masked: null, bank: null } }, FLAGS.VPA_FORMAT],
    ['VPA_FORMAT payer', { payer: { name: 'X', vpa: 'no-at-sign', account_masked: null, bank: null } }, FLAGS.VPA_FORMAT],
    ['MULTI_TXN', { issues: ['multiple_transactions'] }, FLAGS.MULTI_TXN],
    ['EDIT_SUSPECTED', { issues: ['edited_suspected'] }, FLAGS.EDIT_SUSPECTED],
  ];
  it.each(cases)('%s', (_name, over, flag, max) => {
    const { n, v } = run(over, max ?? MAX);
    expect(v.flags).toContain(flag);
    const sev = FLAG_META[flag as keyof typeof FLAG_META].severity;
    if (sev === 'critical') {
      expect(v.critical).toContain(flag);
      expect(decideReview({ critical: v.critical, overallConfidence: n.overallConfidence, threshold: 0.9 })).toBe('needs_review');
    } else expect(v.warnings).toContain(flag);
  });
  it('warnings alone do not block auto-approve', () => {
    const { n, v } = run({ payee: { name: 'X', vpa: 'bad vpa', account_masked: null, bank: null } });
    expect(v.critical).toEqual([]);
    expect(decideReview({ critical: v.critical, overallConfidence: n.overallConfidence, threshold: 0.9 })).toBe('auto_approved');
  });
  it('confidence below firm threshold → review even with no flags', () => {
    const { n, v } = run({ field_confidence: conf({ utr: 0.88 }) });
    expect(v.critical).toEqual([]);
    expect(decideReview({ critical: v.critical, overallConfidence: n.overallConfidence, threshold: 0.9 })).toBe('needs_review');
  });
  it('upi_txn_id alone satisfies UTR_MISSING', () =>
    expect(run({ utr: null, upi_txn_id: 'T123ABC' }).v.flags).not.toContain(FLAGS.UTR_MISSING));
  it('duplicate codes exist with duplicate severity', () => {
    expect(FLAG_META.DUP_UTR.severity).toBe('duplicate');
    expect(FLAG_META.DUP_IMAGE.severity).toBe('duplicate');
  });
  it('describeFlag gives specific text', () => {
    const { n } = run({ utr: '33019876543' });
    expect(describeFlag('UTR_FORMAT', n)).toBe('UTR has 11 digits');
    expect(describeFlag('STATUS_NOT_SUCCESS', { txnStatus: 'pending' })).toBe('Status shows pending');
    expect(describeFlag('UNKNOWN_CODE')).toBe('UNKNOWN_CODE');
  });
});

describe('validateBill', () => {
  const tz = 'Asia/Kolkata';
  const fc = { amount: 0.97, txn_datetime: 0.95, payee: 0.9, utr: 0, payer: 0, txn_status: 0 };
  const bill = (over: Partial<BillRaw> = {}) =>
    billSchema.parse({ merchant_name: 'Sri Murugan Hardware', bill_no: '2231', bill_date: '27/10/2026', total_amount: '1,180.00', totals_seen: ['1,000.00', '1,180.00'], ...over });
  function runBill(over: Partial<BillRaw> = {}, conf: Record<string, number> = fc, max?: number) {
    const b = normalizeBill(bill(over), { messageTs, tz });
    const overall = billOverallConfidence(b, conf);
    return { b, overall, v: validateBill(b, conf, overall, { now: messageTs, maxAmountPaise: max }) };
  }
  it('clean bill has no flags and auto-approves with the same threshold', () => {
    const { v, overall } = runBill();
    expect(v.flags).toEqual([]);
    expect(decideReview({ critical: v.critical, overallConfidence: overall, threshold: 0.9 })).toBe('auto_approved');
  });
  const cases: [string, Partial<BillRaw>, string, Record<string, number>?, number?][] = [
    ['BILL_TOTAL_MISSING', { total_amount: null, totals_seen: [] }, FLAGS.BILL_TOTAL_MISSING],
    ['BILL_TOTAL_MISSING unreadable', { total_amount: '1,1B0', totals_seen: [] }, FLAGS.BILL_TOTAL_MISSING],
    ['MULTI_TOTAL', { total_amount: null }, FLAGS.MULTI_TOTAL],
    ['MULTI_TOTAL total not among totals', { total_amount: '999' }, FLAGS.MULTI_TOTAL],
    ['DATE_MISSING', { bill_date: null }, FLAGS.DATE_MISSING],
    ['DATE_FUTURE', { bill_date: '30/10/2026' }, FLAGS.DATE_FUTURE],
    ['AMOUNT_RANGE zero', { total_amount: '0', totals_seen: [] }, FLAGS.AMOUNT_RANGE],
    ['AMOUNT_RANGE over max', { total_amount: '6,000', totals_seen: [] }, FLAGS.AMOUNT_RANGE, undefined, 5000_00],
    ['LOW_CONF_FIELD total', {}, FLAGS.LOW_CONF_FIELD, { ...fc, amount: 0.6 }],
    ['LOW_CONF_FIELD date', {}, FLAGS.LOW_CONF_FIELD, { ...fc, txn_datetime: 0.5 }],
  ];
  it.each(cases)('%s', (_name, over, flag, conf, max) => {
    const { v, overall } = runBill(over, conf ?? fc, max);
    expect(v.flags).toContain(flag);
    if (FLAG_META[flag as keyof typeof FLAG_META].severity === 'critical') {
      expect(v.critical).toContain(flag);
      expect(decideReview({ critical: v.critical, overallConfidence: overall, threshold: 0.9 })).toBe('needs_review');
    } else expect(v.warnings).toContain(flag);
  });
  it('MULTI_TOTAL replaces BILL_TOTAL_MISSING (one clear flag)', () => {
    expect(runBill({ total_amount: null }).v.flags).not.toContain(FLAGS.BILL_TOTAL_MISSING);
  });
  it('no date read: the message time is never taken as verified (held for correction); low date confidence is ignored', () => {
    const { v } = runBill({ bill_date: null }, { ...fc, txn_datetime: 0 });
    expect(v.critical).toEqual([FLAGS.DATE_FROM_MESSAGE]);
    expect(v.warnings).toEqual([FLAGS.DATE_MISSING]);
  });
  it('never raises UTR / status rules', () => {
    const { v } = runBill({ upi_ref: '123', pay_mode_printed: 'upi' }, { amount: 0.99, txn_datetime: 0.99 });
    for (const f of [FLAGS.UTR_MISSING, FLAGS.UTR_FORMAT, FLAGS.STATUS_NOT_SUCCESS]) expect(v.flags).not.toContain(f);
  });
  it('new system flags have severities and plain labels', () => {
    for (const f of [FLAGS.BILL_TOTAL_MISSING, FLAGS.MULTI_TOTAL, FLAGS.POSSIBLE_SAME_PAYMENT, FLAGS.MULTI_AMOUNT, FLAGS.DIRECTION_GUESSED]) {
      expect(FLAG_META[f].severity).toBe('critical');
      expect(FLAG_META[f].label).toMatch(/^[A-Z][a-z]/);
    }
    for (const f of Object.values(FLAGS)) expect(FLAG_META[f]).toBeDefined();
  });
});

describe('masked UPI IDs', () => {
  it.each(['••••samy@okaxis', '····eril@bpunity', '****hy24@ybl'])('%s is not malformed', (vpa) => {
    const { v } = run({ payer: { name: 'X', vpa, account_masked: null, bank: null } });
    expect(v.flags).not.toContain(FLAGS.VPA_FORMAT);
  });
});

describe('what the reading says is wrong with the photo', () => {
  const fc = { amount: 0.97, txn_datetime: 0.95, payee: 0.9, utr: 0, payer: 0, txn_status: 0 };
  const billWith = (issues: string[]) => {
    const b = normalizeBill(billSchema.parse({ merchant_name: 'Sri Murugan Hardware', bill_no: '2231', bill_date: '27/10/2026', total_amount: '1,180.00', totals_seen: ['1,180.00'] }), { messageTs, tz: 'Asia/Kolkata' });
    return validateBill(b, fc, billOverallConfidence(b, fc), { now: messageTs, issues }).critical;
  };
  it('a blurred photo waits in Review however sure the reading is', () => {
    expect(run({ issues: ['blurry'] }).v.critical).toContain('LOW_CONF_FIELD');
    expect(billWith(['blurry'])).toEqual(['LOW_CONF_FIELD']);
  });
  it('a photo of two bills, or a bill that may be edited, waits in Review', () => {
    expect(billWith(['multiple_transactions'])).toEqual(['MULTI_TXN']);
    expect(billWith(['edited_suspected'])).toEqual(['EDIT_SUSPECTED']);
  });
  it('a photo cut at the edges whose fields are all read is not held for that alone', () => {
    expect(run({ issues: ['cropped', 'non_english'] }).v.critical).toEqual([]);
    expect(billWith(['cropped'])).toEqual([]);
  });
});
