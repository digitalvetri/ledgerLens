import { describe, expect, it } from 'vitest';
import {
  buildTallyReport,
  tallySummaryText,
  type TallyAccount,
  type TallyEntry,
  type TallyInput,
  type TallyLine,
} from './tally';

const d = (s: string) => new Date(`${s}+05:30`);
const ACCTS: TallyAccount[] = [
  { id: 'sbi', kind: 'bank', bankName: 'SBI', accountMasked: 'XX1234' },
  { id: 'hdfc', kind: 'bank', bankName: 'HDFC', accountMasked: 'XX5678' },
  { id: 'cash', kind: 'cash', bankName: null, accountMasked: null },
];
const L = (id: string, o: Partial<TallyLine> = {}): TallyLine => ({
  id, accountId: 'sbi', postedAt: d('2026-11-10T00:00:00'), narration: 'UPI/x', refNo: null,
  debitPaise: 100000, creditPaise: 0, matchState: 'unmatched', transactionId: null, ignoreReason: null, ...o,
});
const E = (id: string, o: Partial<TallyEntry> = {}): TallyEntry => ({
  id, shortId: id.toUpperCase(), txnAt: d('2026-11-10T10:00:00'), amountPaise: 100000, direction: 'outflow',
  partyName: null, narration: null, utr: null, accountId: null, isCash: false, reviewState: 'approved',
  reconState: 'unreconciled', bankLineId: null, payMode: 'upi',
  proofs: [{ kind: 'screenshot', shortId: null, captureId: `c-${id}` }], ...o,
});
const M = (lineId: string, entryId: string, o: Partial<TallyLine> = {}, eo: Partial<TallyEntry> = {}) => ({
  line: L(lineId, { matchState: 'matched', transactionId: entryId, ...o }),
  entry: E(entryId, { reconState: 'matched', bankLineId: lineId, ...eo }),
});
const build = (o: Partial<TallyInput>) =>
  buildTallyReport({
    period: { from: '2026-11-01', to: '2026-11-30' }, accountIds: [], accounts: ACCTS, lines: [], entries: [],
    generatedAt: new Date('2026-12-01T00:00:00Z'), ...o,
  });
const ids = (xs: { id: string }[]) => xs.map((x) => x.id);

describe('buildTallyReport — accounts', () => {
  it('empty accountIds = all bank accounts (cash excluded)', () => {
    expect(ids(build({}).accounts)).toEqual(['sbi', 'hdfc']);
  });

  it('per bank: only the chosen account lines are counted', () => {
    const r = build({ accountIds: ['hdfc'], lines: [L('l1'), L('l2', { accountId: 'hdfc' })] });
    expect(ids(r.accounts)).toEqual(['hdfc']);
    expect(ids(r.buckets.missingProof)).toEqual(['l2']);
    expect(r.coverage.perAccount.map((p) => p.accountId)).toEqual(['hdfc']);
  });

  it('all banks: lines from both accounts, per-account coverage split', () => {
    const a = M('l1', 'e1');
    const r = build({ lines: [a.line, L('l2', { accountId: 'hdfc', debitPaise: 300 })], entries: [a.entry] });
    expect(r.coverage.byCount).toBe(0.5);
    expect(r.coverage.perAccount).toEqual([
      { accountId: 'sbi', byCount: 1, byValue: 1, missingCount: 0, missingValue: 0, lineCount: 1, matchedCount: 1 },
      { accountId: 'hdfc', byCount: 0, byValue: 0, missingCount: 1, missingValue: 300, lineCount: 1, matchedCount: 0 },
    ]);
  });

  it('unknown account ids in accountIds and lines on unknown accounts are ignored', () => {
    const r = build({ accountIds: ['sbi', 'nope'], lines: [L('l1'), L('l2', { accountId: 'nope' }), L('l3', { accountId: 'ghost' })] });
    expect(ids(r.accounts)).toEqual(['sbi']);
    expect(ids(r.buckets.missingProof)).toEqual(['l1']);
  });

  it('a cash account id in accountIds is not a bank and is dropped', () => {
    expect(ids(build({ accountIds: ['cash', 'sbi'] }).accounts)).toEqual(['sbi']);
  });
});

describe('buildTallyReport — buckets', () => {
  it('matched line with its entry lands in matched', () => {
    const a = M('l1', 'e1');
    const r = build({ lines: [a.line], entries: [a.entry] });
    expect(r.buckets.matched).toEqual([{ line: a.line, entry: a.entry }]);
    expect(r.buckets.proofNotInBank).toEqual([]);
    expect(r.coverage.byCount).toBe(1);
  });

  it('matched line whose entry is missing counts as missing proof', () => {
    const r = build({ lines: [L('l1', { matchState: 'matched', transactionId: 'gone' })] });
    expect(ids(r.buckets.missingProof)).toEqual(['l1']);
    expect(r.coverage.byCount).toBe(0);
  });

  it('matched line whose entry was rejected counts as missing proof', () => {
    const a = M('l1', 'e1', {}, { reviewState: 'rejected' });
    const r = build({ lines: [a.line], entries: [a.entry] });
    expect(ids(r.buckets.missingProof)).toEqual(['l1']);
    expect(r.buckets.proofNotInBank).toEqual([]);
  });

  it('manual matches count as matched (via line.transactionId or entry.bankLineId)', () => {
    const a = M('l1', 'e1', {}, { reconState: 'manually_matched' });
    const b = { line: L('l2', { debitPaise: 500 }), entry: E('e2', { reconState: 'manually_matched', bankLineId: 'l2', amountPaise: 500 }) };
    const r = build({ lines: [a.line, b.line], entries: [a.entry, b.entry] });
    expect(r.buckets.matched.map((m) => m.entry.id)).toEqual(['e1', 'e2']);
    expect(r.coverage.byCount).toBe(1);
  });

  it('ignored lines go to ignored and are excluded from coverage and totals', () => {
    const a = M('l1', 'e1');
    const r = build({ lines: [a.line, L('l2', { matchState: 'ignored', ignoreReason: 'bank charges', debitPaise: 59 })], entries: [a.entry] });
    expect(ids(r.buckets.ignored)).toEqual(['l2']);
    expect(r.coverage.byCount).toBe(1);
    expect(r.coverage.byValue).toBe(1);
    expect(r.totals.bankDebits).toBe(100000);
    expect(r.coverage.perAccount[0]!.lineCount).toBe(1);
  });

  it('proof not in bank: unmatched non-cash entry with null account', () => {
    const r = build({ entries: [E('e1')] });
    expect(ids(r.buckets.proofNotInBank)).toEqual(['e1']);
  });

  it('entry known to be on a non-chosen account is excluded when a bank filter is active', () => {
    const r = build({ accountIds: ['sbi'], entries: [E('e1', { accountId: 'hdfc' }), E('e2', { accountId: 'sbi' }), E('e3')] });
    expect(ids(r.buckets.proofNotInBank)).toEqual(['e2', 'e3']);
    expect(r.totals.bookOut).toBe(200000);
  });

  it('cross-bank proof: null-account entry matched to the other bank is not "proof not in bank"', () => {
    // Report for SBI only; e1 was matched to an HDFC line that is not part of this report.
    const r = build({ accountIds: ['sbi'], entries: [E('e1', { reconState: 'matched', bankLineId: 'hdfc-line' })] });
    expect(r.buckets.proofNotInBank).toEqual([]);
  });

  it('cross-bank proof: null-account entry matched to HDFC shows as matched in the all-banks report', () => {
    const a = M('h1', 'e1', { accountId: 'hdfc' });
    const r = build({ lines: [a.line, L('s1', { debitPaise: 1 })], entries: [a.entry] });
    expect(r.buckets.matched[0]!.line.accountId).toBe('hdfc');
    expect(r.coverage.perAccount.find((p) => p.accountId === 'hdfc')!.byCount).toBe(1);
    expect(r.coverage.perAccount.find((p) => p.accountId === 'sbi')!.byCount).toBe(0);
  });

  it('cash bills go to cashEntries, never proofNotInBank, but count in book totals', () => {
    const r = build({ entries: [E('e1', { isCash: true, accountId: 'cash', amountPaise: 2500, payMode: 'cash' })] });
    expect(ids(r.buckets.cashEntries)).toEqual(['e1']);
    expect(r.buckets.proofNotInBank).toEqual([]);
    expect(r.totals.bookOut).toBe(2500);
  });

  it('cash entries stay listed even with a bank filter', () => {
    const r = build({ accountIds: ['hdfc'], entries: [E('e1', { isCash: true, accountId: 'cash' })] });
    expect(ids(r.buckets.cashEntries)).toEqual(['e1']);
  });

  it('rejected and duplicate entries are not considered', () => {
    const r = build({ entries: [E('e1', { reviewState: 'rejected' }), E('e2', { reviewState: 'duplicate' }), E('e3', { direction: 'inflow', amountPaise: 7 })] });
    expect(ids(r.buckets.proofNotInBank)).toEqual(['e3']);
    expect(r.totals).toEqual({ bankDebits: 0, bankCredits: 0, bookOut: 0, bookIn: 7 });
  });

  it('bill + screenshot on one entry is one payment', () => {
    const a = M('l1', 'e1', {}, {
      proofs: [
        { kind: 'screenshot', shortId: 'S1', captureId: 'c1' },
        { kind: 'bill', shortId: 'B1', captureId: 'c2' },
      ],
    });
    const r = build({ lines: [a.line], entries: [a.entry, E('e2', { amountPaise: 300, proofs: [
      { kind: 'bill', shortId: null, captureId: 'c3' }, { kind: 'screenshot', shortId: null, captureId: 'c4' },
    ] })] });
    expect(r.buckets.matched).toHaveLength(1);
    expect(r.totals.bookOut).toBe(100300);
    expect(ids(r.buckets.proofNotInBank)).toEqual(['e2']);
  });

  it('overlap safety: duplicate line ids and two lines claiming one entry are not double counted', () => {
    const a = M('l1', 'e1');
    const dup = L('l2', { matchState: 'matched', transactionId: 'e1' });
    const r = build({ lines: [a.line, a.line, dup], entries: [a.entry] });
    expect(r.buckets.matched).toHaveLength(1);
    expect(ids(r.buckets.missingProof)).toEqual(['l2']);
    expect(r.totals.bankDebits).toBe(200000);
  });

  it('buckets are sorted by date', () => {
    const r = build({
      lines: [L('b', { postedAt: d('2026-11-20T00:00:00') }), L('a', { postedAt: d('2026-11-02T00:00:00') })],
      entries: [E('y', { txnAt: d('2026-11-25T09:00:00') }), E('x', { txnAt: d('2026-11-03T09:00:00') })],
    });
    expect(ids(r.buckets.missingProof)).toEqual(['a', 'b']);
    expect(ids(r.buckets.proofNotInBank)).toEqual(['x', 'y']);
  });
});

describe('buildTallyReport — periods, totals, coverage', () => {
  it('partial period: IST date boundaries inclusive, lines and entries re-filtered', () => {
    const r = build({
      period: { from: '2026-11-10', to: '2026-11-15' },
      lines: [
        L('in1', { postedAt: d('2026-11-10T00:00:00') }),
        L('in2', { postedAt: d('2026-11-15T23:59:00') }),
        L('out', { postedAt: d('2026-11-16T00:00:00') }),
        L('early', { postedAt: new Date('2026-11-09T18:00:00Z') }), // 23:30 IST on the 9th
      ],
      entries: [E('ein', { txnAt: new Date('2026-11-09T19:00:00Z') }), E('eout', { txnAt: d('2026-11-16T08:00:00') }), E('enull', { txnAt: null })],
    });
    expect(ids(r.buckets.missingProof)).toEqual(['in1', 'in2']);
    expect(ids(r.buckets.proofNotInBank)).toEqual(['ein']);
  });

  it('entry paid before the period but matched to an in-period line still counts as matched', () => {
    const a = M('l1', 'e1', { postedAt: d('2026-11-01T00:00:00') }, { txnAt: d('2026-10-31T22:00:00') });
    const r = build({ lines: [a.line], entries: [a.entry] });
    expect(r.buckets.matched).toHaveLength(1);
    expect(r.totals.bookOut).toBe(0);
  });

  it('entry in period matched to a line just after the period is not "proof not in bank"', () => {
    const r = build({ entries: [E('e1', { txnAt: d('2026-11-30T22:00:00'), reconState: 'matched', bankLineId: 'dec-line' })] });
    expect(r.buckets.proofNotInBank).toEqual([]);
  });

  it('totals: bank debits/credits and book in/out (unknown direction counted in neither)', () => {
    const r = build({
      lines: [L('l1', { debitPaise: 500 }), L('l2', { debitPaise: 0, creditPaise: 900 })],
      entries: [E('e1', { amountPaise: 40 }), E('e2', { direction: 'inflow', amountPaise: 60 }), E('e3', { direction: 'unknown', amountPaise: 1 })],
    });
    expect(r.totals).toEqual({ bankDebits: 500, bankCredits: 900, bookOut: 40, bookIn: 60 });
  });

  it('coverage by value differs from by count', () => {
    const a = M('l1', 'e1', { debitPaise: 300 }, { amountPaise: 300 });
    const r = build({ lines: [a.line, L('l2', { debitPaise: 100 }), L('l3', { debitPaise: 0, creditPaise: 600 })], entries: [a.entry] });
    expect(r.coverage.byCount).toBeCloseTo(1 / 3);
    expect(r.coverage.byValue).toBeCloseTo(0.3);
    expect(r.coverage.perAccount[0]!.missingValue).toBe(700);
  });

  it('no lines → coverage 1 everywhere, empty perWeek', () => {
    const r = build({});
    expect(r.coverage.byCount).toBe(1);
    expect(r.coverage.byValue).toBe(1);
    expect(r.coverage.perAccount.every((p) => p.byCount === 1 && p.byValue === 1 && p.lineCount === 0)).toBe(true);
    expect(r.coverage.perWeek).toEqual([]);
  });

  it('only ignored lines → coverage 1', () => {
    const r = build({ lines: [L('l1', { matchState: 'ignored' })] });
    expect(r.coverage.byCount).toBe(1);
  });

  it('perWeek buckets start on Monday (IST) and are sorted', () => {
    const a = M('l1', 'e1', { postedAt: d('2026-11-02T00:00:00') }); // Monday
    const r = build({
      lines: [
        L('l3', { postedAt: d('2026-11-15T23:00:00') }), // Sunday → week of 9 Nov
        a.line,
        L('l2', { postedAt: d('2026-11-08T12:00:00') }), // Sunday → week of 2 Nov
        L('l0', { postedAt: d('2026-11-01T00:00:00') }), // Sunday → week of 26 Oct
      ],
      entries: [a.entry],
    });
    expect(r.coverage.perWeek).toEqual([
      { weekStart: '2026-10-26', byCount: 0, byValue: 0, lines: 1, matched: 0 },
      { weekStart: '2026-11-02', byCount: 0.5, byValue: 0.5, lines: 2, matched: 1 },
      { weekStart: '2026-11-09', byCount: 0, byValue: 0, lines: 1, matched: 0 },
    ]);
  });

  it('generatedAt is ISO and period echoed', () => {
    const r = build({});
    expect(r.generatedAt).toBe('2026-12-01T00:00:00.000Z');
    expect(r.period).toEqual({ from: '2026-11-01', to: '2026-11-30' });
  });
});

describe('tallySummaryText', () => {
  const report = (matchedN: number, missing: number[]) => {
    const ms = Array.from({ length: matchedN }, (_, i) => M(`m${i}`, `e${i}`));
    return build({
      lines: [...ms.map((m) => m.line), ...missing.map((v, i) => L(`x${i}`, { debitPaise: v }))],
      entries: ms.map((m) => m.entry),
    });
  };

  it('formats the sentence with Indian grouping, floored percent and no .00', () => {
    const r = report(92, [2_345_000 - 7 * 100, 100, 100, 100, 100, 100, 100, 100]);
    expect(tallySummaryText(r, { periodLabel: 'Nov 2026', bankLabels: 'SBI, HDFC', link: 'https://x.test/c/abc' })).toBe(
      'Bookkeeping report — Nov 2026 (SBI, HDFC): 92% covered. 8 bank transactions (₹23,450) have no proof. View: https://x.test/c/abc',
    );
  });

  it('keeps real paise, singular wording, omits link when absent', () => {
    const r = report(1, [1050]);
    expect(tallySummaryText(r, { periodLabel: 'Nov 2026', bankLabels: 'SBI' })).toBe(
      'Bookkeeping report — Nov 2026 (SBI): 50% covered. 1 bank transaction (₹10.50) has no proof.',
    );
  });

  it('never rounds up to 100% while proof is missing; full coverage message', () => {
    const r = report(999, [100]);
    expect(tallySummaryText(r, { periodLabel: 'Nov', bankLabels: 'SBI' })).toContain(': 99% covered.');
    expect(tallySummaryText(report(2, []), { periodLabel: 'Nov 2026', bankLabels: 'All banks' })).toBe(
      'Bookkeeping report — Nov 2026 (All banks): 100% covered. All bank transactions have proof.',
    );
  });

  it('lakh grouping in the missing amount', () => {
    const r = report(0, [12_345_600]);
    expect(tallySummaryText(r, { periodLabel: 'Nov 2026', bankLabels: 'HDFC' })).toContain('(₹1,23,456)');
  });
});

describe('empty period (no bank lines)', () => {
  it('coverage records 0 lines so screens show "—", not a misleading 100%', () => {
    const r = build({ lines: [], entries: [E('e1')] });
    expect(r.coverage.lines).toBe(0);
    expect(r.buckets.matched).toHaveLength(0);
  });

  it('only ignored lines → still nothing to compare', () => {
    const r = build({ lines: [L('i1', { matchState: 'ignored', ignoreReason: 'sms_charge' })] });
    expect(r.coverage.lines).toBe(0);
    expect(r.buckets.ignored).toHaveLength(1);
  });

  it('lines outside the period do not count', () => {
    const r = build({ lines: [L('l1', { postedAt: d('2026-10-15T00:00:00') })] });
    expect(r.coverage.lines).toBe(0);
  });

  it('counts the lines it is based on', () => {
    const m = M('l1', 'e1');
    const r = build({ lines: [m.line, L('l2')], entries: [m.entry] });
    expect(r.coverage.lines).toBe(2);
    expect(r.coverage.byCount).toBe(0.5);
  });

  it('summary text says there is nothing to check instead of "100% covered"', () => {
    const r = build({ lines: [] });
    expect(tallySummaryText(r, { periodLabel: 'Dec 2026', bankLabels: 'City Union Bank' })).toBe(
      'Bookkeeping report — Dec 2026 (City Union Bank): no bank transactions to check in this period.',
    );
  });
});
