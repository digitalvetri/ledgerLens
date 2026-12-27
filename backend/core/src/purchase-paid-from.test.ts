import { describe, expect, it } from 'vitest';
import { interpretCaption } from './caption';
import { monthStretches, monthsWithoutStatement } from './statement-coverage';

const own = [{ id: 'a', bankName: 'HDFC Bank', last4: '4321' }];
const kind = (s: string, accounts = own) => interpretCaption(s, [], accounts)?.acct?.kind;

describe('a purchase text that names only the bank', () => {
  it.each([
    '200 purchased from ananth traders hdfc', 'Purchased 200 from Ananth Traders through HDFC', 'bought material 5000 from Vel Agencies hdfc',
    '200 purchased from ananth traders by hdfc xx4321', '200 purchased from ananth traders from our hdfc account', '200 purchased from ananth traders hdfc yesterday', '200 purchased from ananth traders hdfc bank',
  ])('%s: paid', (s) => expect(kind(s)).toBe('payment'));
  it.each([
    '200 purchased from ananth traders', '200 purchased from ananth traders on credit hdfc', '200 purchased from ananth traders pay later hdfc', '200 purchased from ananth traders hdfc balance due',
    '200 purchased from ananth traders, will pay from hdfc', '200 purchased from hdfc', '200 purchased from ananth traders sbi',
  ])('%s: not taken as paid', (s) => expect(kind(s)).not.toBe('payment'));
  it('a supplier named like a bank is still a supplier', () => {
    expect(kind('200 purchased from axis traders', [])).toBe('purchase');
    expect(kind('purchased 500 from federal agencies', [])).toBe('purchase');
  });
  it('no account of the client is known yet: the message is believed', () => expect(kind('200 purchased from ananth traders hdfc', [])).toBe('payment'));
});

describe('months with no bank statement', () => {
  it('Books from April, statements from September: April to August', () => {
    const m = monthsWithoutStatement('2026-04-01', [{ from: '2026-09-01', to: '2026-11-30' }]);
    expect(m).toHaveLength(5);
    expect(monthStretches(m)).toBe('Apr 2026 to Aug 2026');
  });
  it('a gap between statements, over a year end; months after the last statement are not counted', () => {
    const m = monthsWithoutStatement('2025-11-01', [{ from: '2025-11-03', to: '2025-11-29' }, { from: '2026-02-01', to: '2026-02-28' }, { from: '2026-04-01', to: '2026-04-20' }]);
    expect(monthStretches(m)).toBe('Dec 2025 to Jan 2026, Mar 2026');
  });
  it('another account covers the month, one statement covers many, or none at all: nothing to say', () => {
    expect(monthsWithoutStatement('2026-04-01', [{ from: '2026-04-05', to: '2026-06-30' }, { from: '2026-07-01', to: '2026-07-31' }])).toEqual([]);
    expect(monthsWithoutStatement('2026-04-01', [])).toEqual([]);
    expect(monthsWithoutStatement('2026-09-01', [{ from: '2026-04-01', to: '2026-10-31' }])).toEqual([]);
  });
});
