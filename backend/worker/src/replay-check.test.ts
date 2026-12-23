/**
 * Free AI-reading regression checks (no AI, no database): saved AI answers replayed through today's rules, and a guard
 * that the auto-approve gate cannot loosen without someone changing this file on purpose.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decideReview, FLAG_META, LOW_CONF_THRESHOLD, MAX_FUTURE_MS, STALE_MS, normalizeExtraction, validate } from '@ledgerlens/core';
import { billRaw, goodRaw } from '@ledgerlens/core/testutil';
import { DEFAULT_FIRM_SETTINGS } from '@ledgerlens/db';
import { BAND_OK, isAiModel, MAX_AUTO_CORRECTED, MIN_BAND_SAMPLE, MIN_SAMPLE, WINDOW_DAYS } from './processors/ai-accuracy';
import { judgeBill, judgePayment } from './processors/judge-read';
import { replayEntry, replaySummary, RULE_FLAGS, type ReplayRow } from './processors/replay-check';

const MSG = new Date('2026-10-28T06:00:00Z'); // 11:30 IST, after the 10:41 am receipts
const ctx = { messageTs: MSG, tz: 'Asia/Kolkata', maxAmountPaise: 10_00_000_00, clientName: 'Ravi Textiles', clientGstin: null };
const kept = (raw: ReturnType<typeof goodRaw>) => {
  const n = judgePayment(raw as never, ctx).n;
  return { amountPaise: n.amountPaise, txnAt: n.txnAt, utr: n.utr, upiTxnId: n.upiTxnId, provider: n.provider, txnStatus: n.txnStatus, payerName: n.payerName, payerVpa: n.payerVpa, payeeName: n.payeeName, payeeVpa: n.payeeVpa, direction: n.direction };
};
const row = (over: Partial<ReplayRow> & { raws?: unknown[] } = {}): ReplayRow => {
  const raws = over.raws ?? [goodRaw()];
  return { id: over.id ?? 'e1', kind: 'screenshot', attempts: raws.map((raw) => ({ model: 'mock', raw })), ctx, threshold: 0.9, firstState: 'auto_approved', flags: [], corrected: [], ...over, final: over.final ?? (over.kind === 'bill' ? {} : kept(raws[0] as never)) };
};

describe('replay of saved AI answers through today\'s rules', () => {
  it('a clean read is auto-approved and agrees with the kept entry on every field', () => {
    const r = replayEntry(row());
    expect(r).toMatchObject({ state: 'auto_approved', danger: false, drift: false, flags: [] });
    expect(Object.values(r.fields).every((f) => f === 'agree')).toBe(true);
  });

  it('a person corrected the amount of an entry today\'s rules would auto-approve → danger', () => {
    const r = replayEntry(row({ final: { ...kept(goodRaw()), amountPaise: 32_000 }, corrected: ['amountPaise'] }));
    expect(r.danger).toBe(true);
    expect(r.fields.amountPaise).toBe('misread');
    expect(replaySummary([r]).danger).toEqual(['e1']);
  });

  it('a low-confidence read is held, so a correction to it is no danger', () => {
    const raw = goodRaw({ field_confidence: { amount: 0.6, utr: 0.97, txn_datetime: 0.97, payer: 0.9, payee: 0.9, txn_status: 0.99 } });
    const r = replayEntry(row({ raws: [raw], firstState: 'needs_review', final: { ...kept(raw), amountPaise: 1 }, corrected: ['amountPaise'] }));
    expect(r).toMatchObject({ state: 'needs_review', danger: false, drift: false });
    expect(r.flags).toContain('LOW_CONF_FIELD');
  });

  it('the stronger second read decides when the first was held', () => {
    const weak = goodRaw({ field_confidence: { amount: 0.5, utr: 0.97, txn_datetime: 0.97, payer: 0.9, payee: 0.9, txn_status: 0.99 } });
    expect(replayEntry(row({ raws: [weak, goodRaw()], final: kept(goodRaw()) })).state).toBe('auto_approved');
  });

  it('a caption / duplicate doubt on the entry is carried over and holds it; a warning alone does not', () => {
    expect(replayEntry(row({ flags: ['CAPTION_AMOUNT_MISMATCH'], firstState: 'needs_review' })).state).toBe('needs_review');
    const warn = Object.entries(FLAG_META).find(([f, m]) => m.severity === 'warning' && !RULE_FLAGS.has(f))?.[0];
    if (warn) expect(replayEntry(row({ flags: [warn] })).state).toBe('auto_approved');
  });

  it('rules that changed since: an entry once auto-approved that today\'s rules hold is reported', () => {
    const future = goodRaw({ txn_datetime: '28 Oct 2026, 1:00 pm' }); // after the message: DATE_FUTURE
    const s = replaySummary([replayEntry(row({ raws: [future], final: kept(future) }))]);
    expect(s.drift.toReview).toEqual(['e1']);
  });

  it('a bill: handwritten is always held; a printed bill with a clear total is auto-approved', () => {
    const printed = billRaw({ merchant_name: 'Kovai Spares', bill_no: 'KS-9', bill_date: '27/10/2026', total_amount: '7,890.00', totals_seen: ['7,890.00'] });
    const b = judgeBill(printed as never, ctx).b;
    const final = { amountPaise: b.amountPaise, txnAt: b.txnAt, utr: b.utr, direction: b.direction, billNo: b.billNo };
    expect(replayEntry(row({ kind: 'bill', raws: [printed], final })).state).toBe('auto_approved');
    const hand = billRaw({ merchant_name: 'Tea shop', bill_date: '27/10/2026', total_amount: '120', totals_seen: ['120'], handwritten: true });
    expect(replayEntry(row({ kind: 'bill', raws: [hand], firstState: 'needs_review', final })).state).toBe('needs_review');
  });

  it('a saved answer today\'s schema cannot read is counted, never crashes', () => {
    const s = replaySummary([replayEntry(row({ raws: [{ nonsense: true }], final: {} }))]);
    expect(s).toMatchObject({ entries: 1, unreadable: 1, auto: 0, danger: [] });
  });

  it('only AI reads are measured: rules, registers, Tally text and copies are not', () => {
    expect(['claude-haiku-5-5', 'claude-sonnet-5-5', 'mock'].every(isAiModel)).toBe(true);
    expect(['rules (text)', 'rules (caption)', 'tally-text', 'register (no AI)', 'cash book (no AI)', 'payment list (no AI)', 'none (exact duplicate)', 'client clarification', null].some(isAiModel)).toBe(false);
  });
});

/**
 * GUARD — the auto-approve gate. An entry goes to the Ledger without a person only when it has no critical flag and its
 * confidence is at or over the firm's level. Loosening any number or severity below lets more misreads through
 * unseen, so each is pinned here. Changing one is allowed only together with a measured reason (ai:accuracy and
 * ai:replay on real data) written next to the change; tightening is always fine but must also be updated here.
 */
describe('auto-approve gate cannot loosen silently', () => {
  it('numbers', () => {
    expect({
      LOW_CONF_THRESHOLD,
      MAX_FUTURE_MS,
      STALE_MS,
      defaultFirmLevel: DEFAULT_FIRM_SETTINGS.auto_approve_threshold,
      WINDOW_DAYS, MAX_AUTO_CORRECTED, BAND_OK, MIN_SAMPLE, MIN_BAND_SAMPLE,
    }).toEqual({
      LOW_CONF_THRESHOLD: 0.85,
      MAX_FUTURE_MS: 10 * 60_000,
      STALE_MS: 45 * 86_400_000,
      defaultFirmLevel: 0.9,
      WINDOW_DAYS: 90, MAX_AUTO_CORRECTED: 0.05, BAND_OK: 0.02, MIN_SAMPLE: 30, MIN_BAND_SAMPLE: 20,
    });
  });

  it('a firm can never set its level below 0.8 in Settings', () => {
    const src = readFileSync(new URL('../../app-modules/settings/server/routes/api/firm/route.ts', import.meta.url), 'utf8');
    expect(src).toMatch(/auto_approve_threshold: z\.number\(\)\.min\(0\.8\)\.max\(0\.99\)/);
  });

  it('the gate itself: any critical flag holds; confidence below the level holds; at the level passes', () => {
    expect(decideReview({ critical: [], overallConfidence: 0.9, threshold: 0.9 })).toBe('auto_approved');
    expect(decideReview({ critical: [], overallConfidence: 0.8999, threshold: 0.9 })).toBe('needs_review');
    expect(decideReview({ critical: ['LOW_CONF_FIELD'], overallConfidence: 1, threshold: 0.8 })).toBe('needs_review');
  });

  it('flags the read rules raise that hold an entry (none may become a mere warning)', () => {
    const critical = [...RULE_FLAGS].filter((f) => FLAG_META[f as keyof typeof FLAG_META].severity === 'critical').sort();
    expect(critical).toEqual(['AMOUNT_MISSING', 'AMOUNT_RANGE', 'BILL_TOTAL_MISSING', 'DATE_FROM_MESSAGE', 'DATE_FUTURE', 'EDIT_SUSPECTED', 'HANDWRITTEN', 'LOW_CONF_FIELD', 'MULTI_TOTAL', 'MULTI_TXN', 'STATUS_NOT_SUCCESS', 'UTR_FORMAT', 'UTR_MISSING']);
  });

  it('every flag the screenshot rules raise is known to the replay (so none is mistaken for a carried-over doubt)', () => {
    const n = normalizeExtraction(goodRaw({ amount: null, utr: '12AB', txn_datetime: null, txn_status: 'failed', payer: { name: 'x', vpa: 'bad vpa', account_masked: null, bank: null }, issues: ['multiple_transactions', 'edited_suspected'] }) as never, { messageTs: MSG, tz: 'Asia/Kolkata' });
    for (const f of validate(n, { messageTs: MSG, maxAmountPaise: 1, issues: ['multiple_transactions', 'edited_suspected'] }).flags) expect(RULE_FLAGS.has(f)).toBe(true);
  });
});
