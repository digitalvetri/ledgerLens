import { describe, expect, it } from 'vitest';
import { extractionSchema } from './extraction/schema';
import { normalizeExtraction } from './extraction/normalize';
import { decideReview, describeFlag, FLAG_META, FLAGS, validate } from './validate';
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
