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

describe('matchTransactions — card window, card last-4, accounts', () => {
  it('card bill matches a POS line 2 days later; non-card does not', () => {
    const card = matchTransactions(
      [T('t1', { payMode: 'card', amountPaise: 45000 })],
      [L('l1', { debitPaise: 45000, postedAt: d('2026-10-29T00:00:00') })],
    );
    expect(card.matches).toEqual([{ transactionId: 't1', bankLineId: 'l1', method: 'amount_date' }]);
    const upi = matchTransactions(
      [T('t1', { payMode: 'upi', amountPaise: 45000 })],
      [L('l1', { debitPaise: 45000, postedAt: d('2026-10-29T00:00:00') })],
    );
    expect(upi.matches).toEqual([]);
  });

  it('card window stops at 3 days', () => {
    const r = matchTransactions(
      [T('t1', { payMode: 'card', amountPaise: 45000 })],
      [L('l1', { debitPaise: 45000, postedAt: d('2026-10-30T00:00:00') })],
    );
    expect(r.matches).toEqual([]);
  });

  it('card last-4 in narration wins among same-amount candidates', () => {
    const r = matchTransactions(
      [T('t1', { payMode: 'card', cardLast4: '4321' })],
      [
        L('l1', { debitPaise: 100000, narration: 'POS 512345XXXXXX9999 AMAZON' }),
        L('l2', { debitPaise: 100000, narration: 'POS 512345XXXXXX4321 CROMA', postedAt: d('2026-10-28T00:00:00') }),
      ],
    );
    expect(r.matches).toEqual([{ transactionId: 't1', bankLineId: 'l2', method: 'amount_date' }]);
    expect(r.linesUnmatched).toEqual(['l1']);
  });

  it('card last-4 is ignored when two candidate narrations contain it, or digits are part of a longer number', () => {
    const two = matchTransactions(
      [T('t1', { cardLast4: '4321' })],
      [L('l1', { debitPaise: 100000, narration: 'POS XX4321' }), L('l2', { debitPaise: 100000, narration: 'POS XX4321' })],
    );
    expect(two.matches).toEqual([]);
    const longer = matchTransactions(
      [T('t1', { cardLast4: '4321' })],
      [L('l1', { debitPaise: 100000, narration: 'REF 943219' }), L('l2', { debitPaise: 100000, narration: 'NEFT' })],
    );
    expect(longer.matches).toEqual([]);
  });

  it('a strong card match frees the remaining pair for the uniqueness rule', () => {
    const r = matchTransactions(
      [T('t1', { cardLast4: '4321' }), T('t2', {})],
      [L('l1', { debitPaise: 100000, narration: 'POS XX4321' }), L('l2', { debitPaise: 100000, narration: 'UPI/x' })],
    );
    expect(r.matches).toEqual([
      { transactionId: 't1', bankLineId: 'l1', method: 'amount_date' },
      { transactionId: 't2', bankLineId: 'l2', method: 'amount_date' },
    ]);
  });

  it('txn with an account only matches lines on that account or with no account', () => {
    const r = matchTransactions(
      [T('t1', { accountId: 'sbi' })],
      [L('l1', { debitPaise: 100000, accountId: 'hdfc' })],
    );
    expect(r.matches).toEqual([]);
    const same = matchTransactions([T('t1', { accountId: 'sbi' })], [L('l1', { debitPaise: 100000, accountId: 'sbi' })]);
    expect(same.matches).toEqual([{ transactionId: 't1', bankLineId: 'l1', method: 'amount_date', accountId: 'sbi' }]);
    const noAcct = matchTransactions([T('t1', { accountId: 'sbi' })], [L('l1', { debitPaise: 100000 })]);
    expect(noAcct.matches).toHaveLength(1);
  });

  it('account restriction also applies to UTR matches', () => {
    const r = matchTransactions(
      [T('t1', { utr: '330198765432', accountId: 'sbi' })],
      [L('l1', { extractedUtr: '330198765432', debitPaise: 100000, accountId: 'hdfc' })],
    );
    expect(r.matches).toEqual([]);
  });

  it('txn with null account matches any bank and reports the line account', () => {
    const r = matchTransactions(
      [T('t1', { accountId: null, amountPaise: 777 })],
      [L('l1', { debitPaise: 777, accountId: 'hdfc' }), L('l2', { debitPaise: 5, accountId: 'sbi' })],
    );
    expect(r.matches).toEqual([{ transactionId: 't1', bankLineId: 'l1', method: 'amount_date', accountId: 'hdfc' }]);
  });

  it('account scoping disambiguates otherwise ambiguous same-amount lines', () => {
    const r = matchTransactions(
      [T('t1', { accountId: 'sbi' })],
      [L('l1', { debitPaise: 100000, accountId: 'sbi' }), L('l2', { debitPaise: 100000, accountId: 'hdfc' })],
    );
    expect(r.matches.map((m) => m.bankLineId)).toEqual(['l1']);
  });
  it('same amount and day: the person named in the bank line tells the payments apart; two of one person stay unmatched', () => {
    const at = new Date('2026-11-20T06:30:00Z');
    const t = (id: string, partyName: string) => ({ id, utr: null, amountPaise: 10000, txnAt: at, direction: 'outflow' as const, partyName });
    const l = (id: string, narration: string) => ({ id, extractedUtr: null, refNo: null, postedAt: at, debitPaise: 10000, creditPaise: 0, narration });
    const r = matchTransactions([t('a', 'Thushyanthan R'), t('b', 'Kannan Stores')], [l('1', 'UPI/DR/KANNAN S/ICIC'), l('2', 'UPI/DR/THUSHYAN/IOBA')]);
    expect(r.matches.map((m) => [m.transactionId, m.bankLineId]).sort()).toEqual([['a', '2'], ['b', '1']]);
    expect(matchTransactions([t('a', 'Ravi Kumar'), t('b', 'Ravi Kumar')], [l('1', 'UPI/RAVI'), l('2', 'UPI/RAVI KUM')]).matches).toEqual([]);
  });
});

describe('invoices', () => {
  const d = (s: string) => new Date(`${s}T06:30:00Z`);
  const inv = (id: string, partyName: string, amountPaise: number, day: string): ReconTxn => ({ id, utr: null, amountPaise, txnAt: d(day), direction: 'inflow', partyName, invoice: true });
  const credit = (id: string, narration: string, creditPaise: number, day: string): ReconLine => ({ id, extractedUtr: null, refNo: null, postedAt: d(day), debitPaise: 0, creditPaise, narration });
  const pairs = (t: ReconTxn[], l: ReconLine[]) => matchTransactions(t, l).matches.map((m) => `${m.transactionId}-${m.bankLineId}`);

  it('is paid weeks later by a line of its exact amount that names the party, however spaced', () => {
    expect(pairs([inv('i', 'Sai Krishna Tiles & Sanitary', 690000, '2026-11-04')], [credit('l', 'NEFT CR-SAIKRISHNA TILES AND SANITARY-X', 690000, '2026-11-25')])).toEqual(['i-l']);
    expect(pairs([inv('i', 'Sai Krishna Tiles', 690000, '2026-11-04')], [credit('l', 'NEFT CR-SOMEONE', 690000, '2026-11-25')])).toEqual([]);
    expect(pairs([inv('i', 'Sai Krishna Tiles', 690000, '2026-05-04')], [credit('l', 'SAI KRISHNA TILES', 690000, '2026-11-25')])).toEqual([]);
    expect(pairs([inv('i', 'Sai Krishna Tiles', 690000, '2026-11-30')], [credit('l', 'SAI KRISHNA TILES', 690000, '2026-11-25')])).toEqual([]);
  });
  it('the oldest invoice of the amount is paid first', () =>
    expect(pairs([inv('new', 'Target', 500000, '2026-11-10'), inv('old', 'Target', 500000, '2026-11-01')], [credit('l2', 'TARGET', 500000, '2026-11-25'), credit('l1', 'TARGET', 500000, '2026-11-20')])).toEqual(['old-l1', 'new-l2']));
  it('never takes a line that names another party, nor a name inside a longer one', () =>
    expect(pairs([inv('a', 'Murugan', 500000, '2026-11-20'), inv('b', 'Sakthi Murugan Traders', 700000, '2026-11-20')], [credit('l', 'NEFT SAKTHI MURUGAN TRADERS', 500000, '2026-11-20')])).toEqual([]));
  it('a payment proof of the same amount and day takes the line, not the invoice', () =>
    expect(pairs([inv('i', 'Target', 500000, '2026-11-20'), { ...inv('p', 'Target', 500000, '2026-11-20'), invoice: false }], [credit('l', 'UPI TARGET', 500000, '2026-11-20')])).toEqual(['p-l']));
});
