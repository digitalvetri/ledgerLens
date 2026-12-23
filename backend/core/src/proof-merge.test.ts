import { describe, expect, it } from 'vitest';
import { findSamePayment, normalizeMerchant, PROOF_PRIORITY, type Candidate, type NewProof } from './proof-merge';

const d = (s: string) => new Date(`${s}+05:30`);
const N = (o: Partial<NewProof> = {}): NewProof => ({
  kind: 'bill',
  clientId: 'c1',
  amountPaise: 150000,
  direction: 'outflow',
  txnAt: d('2026-11-12T14:00:00'),
  ...o,
});
const C = (id: string, o: Partial<Candidate> = {}): Candidate => ({
  id,
  clientId: 'c1',
  amountPaise: 150000,
  direction: 'outflow',
  txnAt: d('2026-11-12T10:00:00'),
  reviewState: 'auto_approved',
  source: 'screenshot',
  proofKinds: ['screenshot'],
  ...o,
});

describe('PROOF_PRIORITY', () => {
  it('screenshot > bill > text > manual', () => {
    expect(PROOF_PRIORITY.screenshot).toBeGreaterThan(PROOF_PRIORITY.bill);
    expect(PROOF_PRIORITY.bill).toBeGreaterThan(PROOF_PRIORITY.text);
    expect(PROOF_PRIORITY.text).toBeGreaterThan(PROOF_PRIORITY.manual);
  });
});

describe('findSamePayment', () => {
  it('no candidates → new', () => {
    expect(findSamePayment(N(), [])).toEqual({ action: 'new' });
  });

  describe('entries made from bank statement lines: the UPI number decides, not the amount and the day', () => {
    const line = (id: string, bankRef: string | null) => C(id, { source: 'statement', proofKinds: [], utr: null, bankRef });
    const shot = (utr: string | null) => N({ kind: 'screenshot', merchant: 'M S K G', utr });
    it('two lines of that amount: the one with the same number is it', () => {
      expect(findSamePayment(shot('669058990492'), [line('a', '669063389865'), line('b', '669058990492')])).toEqual({ action: 'promote', entryId: 'b' });
      expect(findSamePayment(shot('669058990492'), [line('a', null), line('b', '669058990492')])).toEqual({ action: 'promote', entryId: 'b' });
    });
    it('only lines with other numbers: a new payment, never asked or attached to one of them', () => {
      expect(findSamePayment(shot('669058990492'), [line('a', '669063389865')])).toEqual({ action: 'new' });
      expect(findSamePayment(shot('669058990492'), [line('a', '669063389865'), line('c', '669707787643')])).toEqual({ action: 'new' });
    });
    it('no number on one side, or not a UPI number: as before', () => {
      expect(findSamePayment(shot(null), [line('a', '669063389865'), line('b', '669058990492')])).toMatchObject({ action: 'ambiguous' });
      expect(findSamePayment(shot('669058990492'), [line('a', '004512')])).toEqual({ action: 'promote', entryId: 'a' });
    });
  });

  it('bill + one matching screenshot entry → attach', () => {
    expect(findSamePayment(N(), [C('e1')])).toEqual({ action: 'attach', entryId: 'e1' });
  });

  it('screenshot + one bill-only entry → promote', () => {
    const r = findSamePayment(N({ kind: 'screenshot' }), [C('e1', { source: 'bill', proofKinds: ['bill'] })]);
    expect(r).toEqual({ action: 'promote', entryId: 'e1' });
  });

  // A typed message pairs with a proof only when something besides the amount and the day agrees (the person, or a
  // reference): amount + day alone is held for the client to say.
  it('bill + one text-only entry naming the same shop → promote', () => {
    const r = findSamePayment(N({ merchant: 'Sri Murugan Stores' }), [C('e1', { source: 'text', proofKinds: ['text'], partyName: 'Murugan Stores' })]);
    expect(r).toEqual({ action: 'promote', entryId: 'e1' });
  });

  it('screenshot + one text-only entry naming the same person → promote', () => {
    const r = findSamePayment(N({ kind: 'screenshot', merchant: 'SHANMUGAM K' }), [C('e1', { source: 'text', proofKinds: ['text'], partyName: 'Shanmugam' })]);
    expect(r).toEqual({ action: 'promote', entryId: 'e1' });
  });

  it('text + one screenshot entry, same person → attach', () => {
    expect(findSamePayment(N({ kind: 'text', merchant: 'Plumber Shanmugam' }), [C('e1', { partyName: 'SHANMUGAM K' })])).toEqual({ action: 'attach', entryId: 'e1' });
  });

  it('text + one bill entry, same shop → attach', () => {
    const r = findSamePayment(N({ kind: 'text', merchant: 'Kovai Traders' }), [C('e1', { source: 'bill', proofKinds: ['bill'], partyName: 'Kovai Traders' })]);
    expect(r).toEqual({ action: 'attach', entryId: 'e1' });
  });

  it('text + manual entry, same person → promote', () => {
    const r = findSamePayment(N({ kind: 'text', merchant: 'Ravi' }), [C('e1', { source: 'manual', proofKinds: [], partyName: 'Ravi Kumar' })]);
    expect(r).toEqual({ action: 'promote', entryId: 'e1' });
  });

  it('text + screenshot with only the amount and day in common → held (ambiguous), never linked', () => {
    expect(findSamePayment(N({ kind: 'text' }), [C('e1')])).toEqual({ action: 'ambiguous', candidateIds: ['e1'] });
    expect(findSamePayment(N({ kind: 'screenshot' }), [C('e1', { source: 'text', proofKinds: ['text'] })])).toEqual({ action: 'ambiguous', candidateIds: ['e1'] });
  });

  it('text + screenshot with the same UTR → linked even without names', () => {
    expect(findSamePayment(N({ kind: 'screenshot', utr: '412345678901' }), [C('e1', { source: 'text', proofKinds: ['text'], utr: '412345678901' })])).toEqual({ action: 'promote', entryId: 'e1' });
  });

  it('message first, proof days later: same person → linked up to a week apart; not beyond', () => {
    const text = C('e1', { source: 'text', proofKinds: ['text'], partyName: 'Shanmugam', txnAt: d('2026-11-15T09:00:00') });
    expect(findSamePayment(N({ kind: 'screenshot', merchant: 'Shanmugam K', txnAt: d('2026-11-10T18:00:00') }), [text])).toEqual({ action: 'promote', entryId: 'e1' });
    expect(findSamePayment(N({ kind: 'screenshot', merchant: 'Shanmugam K', txnAt: d('2026-11-01T18:00:00') }), [text])).toEqual({ action: 'new' });
    // Days apart and a different person: not the same payment.
    expect(findSamePayment(N({ kind: 'screenshot', merchant: 'Kumar Traders', txnAt: d('2026-11-10T18:00:00') }), [text])).toEqual({ action: 'new' });
  });

  it('two legitimate payments of the same amount to different people → kept as its own entry (held), never merged', () => {
    const r = findSamePayment(N({ kind: 'screenshot', merchant: 'Kumar' }), [C('e1', { source: 'text', proofKinds: ['text'], partyName: 'Shanmugam' })]);
    expect(r).toEqual({ action: 'ambiguous', candidateIds: ['e1'] });
  });

  it('more than one candidate → ambiguous with all ids', () => {
    const r = findSamePayment(N(), [C('e1'), C('e2', { source: 'text', proofKinds: ['text'] })]);
    expect(r).toEqual({ action: 'ambiguous', candidateIds: ['e1', 'e2'] });
  });

  it('different client never matches', () => {
    expect(findSamePayment(N(), [C('e1', { clientId: 'c2' })])).toEqual({ action: 'new' });
  });

  it('different amount never matches', () => {
    expect(findSamePayment(N(), [C('e1', { amountPaise: 150001 })])).toEqual({ action: 'new' });
  });

  it('opposite direction never matches', () => {
    expect(findSamePayment(N(), [C('e1', { direction: 'inflow' })])).toEqual({ action: 'new' });
  });

  it('unknown direction is compatible on either side', () => {
    expect(findSamePayment(N({ direction: 'unknown' }), [C('e1', { direction: 'inflow' })])).toEqual({ action: 'attach', entryId: 'e1' });
    expect(findSamePayment(N(), [C('e1', { direction: 'unknown' })])).toEqual({ action: 'attach', entryId: 'e1' });
  });

  it('± 1 calendar day matches, 2 days does not', () => {
    expect(findSamePayment(N(), [C('e1', { txnAt: d('2026-11-11T00:05:00') })]).action).toBe('attach');
    expect(findSamePayment(N(), [C('e1', { txnAt: d('2026-11-13T23:55:00') })]).action).toBe('attach');
    expect(findSamePayment(N(), [C('e1', { txnAt: d('2026-11-10T23:59:00') })]).action).toBe('new');
    expect(findSamePayment(N(), [C('e1', { txnAt: d('2026-11-14T00:01:00') })]).action).toBe('new');
  });

  it('day difference is calendar days in IST, not 24h windows', () => {
    // 11 Nov 00:10 IST vs 12 Nov 23:50 IST is ~48h apart but only 1 calendar day
    const r = findSamePayment(N({ txnAt: d('2026-11-12T23:50:00') }), [C('e1', { txnAt: d('2026-11-11T00:10:00') })]);
    expect(r.action).toBe('attach');
    // 10 Nov 23:50 IST vs 12 Nov 00:10 IST is ~24h20m apart but 2 calendar days
    const r2 = findSamePayment(N({ txnAt: d('2026-11-12T00:10:00') }), [C('e1', { txnAt: d('2026-11-10T23:50:00') })]);
    expect(r2.action).toBe('new');
  });

  it('respects a custom tz', () => {
    // In UTC these are 2026-11-11T23:00Z and 2026-11-13T01:00Z → 2 days apart; in IST 12 Nov 04:30 and 13 Nov 06:30 → 1 day
    const p = N({ txnAt: new Date('2026-11-13T01:00:00Z') });
    const c = [C('e1', { txnAt: new Date('2026-11-11T23:00:00Z') })];
    expect(findSamePayment(p, c, 'UTC').action).toBe('new');
    expect(findSamePayment(p, c).action).toBe('attach');
  });

  it('candidate without a date is ignored', () => {
    expect(findSamePayment(N(), [C('e1', { txnAt: null })])).toEqual({ action: 'new' });
  });

  it('rejected and duplicate entries are ignored', () => {
    expect(findSamePayment(N(), [C('e1', { reviewState: 'rejected' }), C('e2', { reviewState: 'duplicate' })])).toEqual({ action: 'new' });
  });

  it('needs_review and approved entries are candidates', () => {
    expect(findSamePayment(N(), [C('e1', { reviewState: 'needs_review' })]).action).toBe('attach');
    expect(findSamePayment(N(), [C('e1', { reviewState: 'approved' })]).action).toBe('attach');
  });

  it('entry already holding a proof of the same kind is skipped', () => {
    expect(findSamePayment(N(), [C('e1', { proofKinds: ['screenshot', 'bill'] })])).toEqual({ action: 'new' });
    expect(findSamePayment(N({ kind: 'screenshot' }), [C('e1')])).toEqual({ action: 'new' });
  });

  it('same-kind exclusion can turn ambiguous into a single attach', () => {
    const r = findSamePayment(N(), [C('e1', { proofKinds: ['screenshot', 'bill'] }), C('e2')]);
    expect(r).toEqual({ action: 'attach', entryId: 'e2' });
  });

  it('duplicate bill: same merchant + bill no + amount, regardless of date', () => {
    const r = findSamePayment(N({ merchant: 'Sri Murugan Stores', billNo: 'INV-0042', txnAt: d('2026-11-30T10:00:00') }), [
      C('e1', { source: 'bill', proofKinds: ['bill'], partyName: 'SRI MURUGAN STORES.', billNo: 'inv 0042', txnAt: d('2026-11-01T10:00:00') }),
    ]);
    expect(r).toEqual({ action: 'duplicate', entryId: 'e1' });
  });

  it('duplicate check runs before the same-payment match', () => {
    const r = findSamePayment(N({ merchant: 'Kovai Traders', billNo: '77' }), [
      C('e1'),
      C('e2', { source: 'bill', proofKinds: ['bill'], partyName: 'M/s. Kovai Traders Pvt Ltd', billNo: '77' }),
    ]);
    expect(r).toEqual({ action: 'duplicate', entryId: 'e2' });
  });

  it('same bill no but different amount or merchant is not a duplicate', () => {
    const cand = C('e1', { source: 'bill', proofKinds: ['bill'], partyName: 'Kovai Traders', billNo: '77', txnAt: d('2026-10-01T10:00:00') });
    expect(findSamePayment(N({ merchant: 'Kovai Traders', billNo: '77', amountPaise: 99900 }), [cand]).action).toBe('new');
    expect(findSamePayment(N({ merchant: 'Selvam Agencies', billNo: '77' }), [cand]).action).toBe('new');
  });

  it('bill without bill no never short-circuits to duplicate', () => {
    const r = findSamePayment(N({ merchant: 'Kovai Traders', billNo: null }), [
      C('e1', { source: 'bill', proofKinds: ['bill'], partyName: 'Kovai Traders', billNo: null, txnAt: d('2026-10-01T10:00:00') }),
    ]);
    expect(r).toEqual({ action: 'new' });
  });

  it('duplicate check only applies to bills, and ignores rejected entries and other clients', () => {
    const cand = C('e1', { source: 'bill', proofKinds: ['bill'], partyName: 'Kovai Traders', billNo: '77' });
    expect(findSamePayment(N({ kind: 'screenshot', merchant: 'Kovai Traders', billNo: '77' }), [cand])).toEqual({ action: 'promote', entryId: 'e1' });
    expect(findSamePayment(N({ merchant: 'Kovai Traders', billNo: '77' }), [{ ...cand, reviewState: 'rejected' }]).action).toBe('new');
    expect(findSamePayment(N({ merchant: 'Kovai Traders', billNo: '77' }), [{ ...cand, clientId: 'c9' }]).action).toBe('new');
  });

  it('normalizeMerchant strips punctuation, case and legal suffixes', () => {
    expect(normalizeMerchant('M/s. Sri Murugan Stores Pvt. Ltd.')).toBe('srimuruganstores');
    expect(normalizeMerchant(null)).toBe('');
  });
});
