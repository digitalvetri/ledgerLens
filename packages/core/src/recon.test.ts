import { describe, expect, it } from 'vitest';
import { matchTransactions, type ReconLine, type ReconTxn } from './recon';

const d = (s: string) => new Date(`${s}+05:30`);
const T = (id: string, o: Partial<ReconTxn>): ReconTxn => ({ id, utr: null, amountPaise: 100000, txnAt: d('2026-10-27T10:00:00'), direction: 'outflow', ...o });
const L = (id: string, o: Partial<ReconLine>): ReconLine => ({ id, extractedUtr: null, refNo: null, postedAt: d('2026-10-27T00:00:00'), debitPaise: 0, creditPaise: 0, ...o });

describe('matchTransactions', () => {
  it('pass 1 matches exact UTR from narration or ref_no', () => {
    const r = matchTransactions(
      [T('t1', { utr: '330198765432', amountPaise: 320000 }), T('t2', { utr: '330112345678', direction: 'inflow' })],
      [L('l1', { extractedUtr: '330198765432', debitPaise: 320000 }), L('l2', { refNo: '3301 1234 5678', creditPaise: 999 })],
    );
    expect(r.matches).toEqual([
      { transactionId: 't1', bankLineId: 'l1', method: 'utr' },
      { transactionId: 't2', bankLineId: 'l2', method: 'utr' },
    ]);
    expect(r.txnUnmatched).toEqual([]);
    expect(r.linesUnmatched).toEqual([]);
  });

  it('pass 2 matches amount + date ± 1 day + direction', () => {
    const r = matchTransactions(
      [T('t1', { amountPaise: 85000, txnAt: d('2026-10-27T23:50:00') })],
      [L('l1', { debitPaise: 85000, postedAt: d('2026-10-28T00:00:00') })],
    );
    expect(r.matches).toEqual([{ transactionId: 't1', bankLineId: 'l1', method: 'amount_date' }]);
  });

  it('pass 2 rejects 2-day gaps and wrong direction', () => {
    const r = matchTransactions(
      [T('t1', { amountPaise: 85000 }), T('t2', { amountPaise: 5000, direction: 'inflow' })],
      [L('l1', { debitPaise: 85000, postedAt: d('2026-10-29T00:00:00') }), L('l2', { debitPaise: 5000 })],
    );
    expect(r.matches).toEqual([]);
    expect(r.txnUnmatched).toEqual(['t1', 't2']);
    expect(r.linesUnmatched).toEqual(['l1', 'l2']);
  });

  it('ambiguous candidates are left unmatched (both directions of uniqueness)', () => {
    const twoLines = matchTransactions([T('t1', {})], [L('l1', { debitPaise: 100000 }), L('l2', { debitPaise: 100000 })]);
    expect(twoLines.matches).toEqual([]);
    const twoTxns = matchTransactions([T('t1', {}), T('t2', {})], [L('l1', { debitPaise: 100000 })]);
    expect(twoTxns.matches).toEqual([]);
  });

  it('unknown direction matches either side', () => {
    const r = matchTransactions([T('t1', { direction: 'unknown' })], [L('l1', { creditPaise: 100000 })]);
    expect(r.matches[0]?.method).toBe('amount_date');
  });

  it('known but different UTRs never pair by amount', () => {
    const r = matchTransactions([T('t1', { utr: '111111111111' })], [L('l1', { extractedUtr: '222222222222', debitPaise: 100000 })]);
    expect(r.matches).toEqual([]);
  });

  it('a UTR match removes the line from pass 2 and each line is used once', () => {
    const r = matchTransactions(
      [T('t1', { utr: '330198765432' }), T('t2', {})],
      [L('l1', { extractedUtr: '330198765432', debitPaise: 100000 })],
    );
    expect(r.matches).toEqual([{ transactionId: 't1', bankLineId: 'l1', method: 'utr' }]);
    expect(r.txnUnmatched).toEqual(['t2']);
  });
});
