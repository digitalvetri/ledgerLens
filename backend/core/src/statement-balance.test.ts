import { describe, expect, it } from 'vitest';
import { wallClockToDate } from './dates';
import type { StatementLine } from './statement';
import { checkRunningBalance, lineHash, orderByRunningBalance } from './statement-balance';

const day = (d: number) => wallClockToDate('Asia/Kolkata', 2026, 11, d);
const L = (debit: number, credit: number, bal: number | null): StatementLine => ({
  postedAt: day(1), narration: 'x', refNo: null, extractedUtr: null, debitPaise: debit, creditPaise: credit, balancePaise: bal,
});

describe('checkRunningBalance', () => {
  it('accepts a consistent statement and derives opening/closing', () => {
    expect(checkRunningBalance([L(100, 0, 900), L(0, 50, 950), L(10, 0, 940)])).toEqual({
      ok: true, badRow: null, opening: 1000, closing: 940,
    });
  });

  it('reports the 1-based bad row', () => {
    expect(checkRunningBalance([L(100, 0, 900), L(0, 50, 960), L(10, 0, 950)])).toMatchObject({ ok: false, badRow: 2 });
    expect(checkRunningBalance([L(100, 0, 900)], 1100)).toMatchObject({ ok: false, badRow: 1, opening: 1100 });
  });

  it('tolerates 1 paise, skips rows without a balance but carries the running total', () => {
    expect(checkRunningBalance([L(100, 0, 901), L(0, 50, 951)], 1000).ok).toBe(true);
    expect(checkRunningBalance([L(100, 0, 900), L(0, 50, null), L(10, 0, 940)])).toEqual({
      ok: true, badRow: null, opening: 1000, closing: 940,
    });
    expect(checkRunningBalance([L(100, 0, 900), L(0, 50, null), L(10, 0, 990)])).toMatchObject({ ok: false, badRow: 3 });
    // derived opening unwinds rows before the first shown balance
    expect(checkRunningBalance([L(100, 0, null), L(0, 50, 950)])).toMatchObject({ ok: true, opening: 1000, closing: 950 });
  });

  it('handles no balances at all and empty input', () => {
    expect(checkRunningBalance([L(1, 0, null)])).toEqual({ ok: true, badRow: null, opening: null, closing: null });
    expect(checkRunningBalance([])).toEqual({ ok: true, badRow: null, opening: null, closing: null });
  });
});

describe('lineHash', () => {
  const base = { accountId: 'acc1', postedAt: day(2), amountPaise: -1_250_000, narration: 'UPI/DR/330112345678/KUMAR  YARNS', balancePaise: 3_984_560 };

  it('is a stable sha256 hex that ignores narration case, punctuation and spacing', () => {
    const h = lineHash(base);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(lineHash({ ...base })).toBe(h);
    expect(lineHash({ ...base, narration: 'upi dr 330112345678 kumar yarns' })).not.toBe(h); // spaces vs slashes differ
    expect(lineHash({ ...base, narration: 'upi/dr/330112345678/kumar yarns' })).toBe(h);
    // same IST day, different instant → same hash
    expect(lineHash({ ...base, postedAt: new Date(day(2).getTime() + 20 * 3600_000) })).toBe(h);
    expect(lineHash({ ...base, postedAt: day(3) })).not.toBe(h);
    expect(lineHash({ ...base, amountPaise: 1_250_000 })).not.toBe(h);
    expect(lineHash({ ...base, accountId: 'acc2' })).not.toBe(h);
  });

  it('uses the ordinal only when there is no balance', () => {
    expect(lineHash({ ...base, ordinal: 1 })).toBe(lineHash({ ...base, ordinal: 2 }));
    const nb = { ...base, balancePaise: null };
    expect(lineHash({ ...nb, ordinal: 1 })).not.toBe(lineHash({ ...nb, ordinal: 2 }));
    expect(lineHash({ ...nb })).toBe(lineHash({ ...nb, ordinal: 0 }));
  });
});

describe('orderByRunningBalance', () => {
  const d = new Date('2026-12-02T00:00:00+05:30');
  const L = (id: string, dr: number, cr: number, bal: number | null, day = d) => ({ id, postedAt: day, debitPaise: dr, creditPaise: cr, balancePaise: bal, accountId: 'a' });
  it('puts same-day lines back in bank order from the balances', () => {
    // opening 50,000.00 → −1,250 → −3,400 → −650 → +15,000 → −2,100 → −17.70
    const shuffled = [L('sms', 1770, 0, 5758230), L('imps', 210000, 0, 5760000), L('a', 125000, 0, 4875000), L('b', 340000, 0, 4535000), L('c', 65000, 0, 4470000), L('neft', 0, 1500000, 5970000)];
    expect(orderByRunningBalance(shuffled).map((l) => l.id)).toEqual(['a', 'b', 'c', 'neft', 'imps', 'sms']);
  });
  it('keeps different days in date order and lines without balance last in their day', () => {
    const d2 = new Date('2026-12-03T00:00:00+05:30');
    const out = orderByRunningBalance([L('x', 100, 0, null, d2), L('y', 0, 100, 1100, d2), L('z', 100, 0, 1000, d)]);
    expect(out.map((l) => l.id)).toEqual(['z', 'y', 'x']);
  });
});
