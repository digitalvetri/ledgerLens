import { describe, expect, it } from 'vitest';
import { DEFAULT_TEXT_RULES, parseTextEntry, textAutoApprove, type TextEntry } from './text-entry';

const d = (s: string) => new Date(`${s}+05:30`);
const TS = d('2026-11-20T15:00:00');
const P = (body: string, ts = TS) => parseTextEntry(body, ts);

function expectEntry(e: TextEntry, o: Partial<TextEntry>) {
  expect(e).toMatchObject(o);
}

describe('parseTextEntry: amounts', () => {
  it('"tea 40" → ₹40, outflow guessed, no party', () => {
    const e = P('tea 40');
    expectEntry(e, { isEntry: true, amountPaise: 4000, direction: 'outflow', mode: 'unknown', partyName: null, bankHint: null });
    expect(e.flags).toEqual(['DIRECTION_GUESSED']);
    expect(e.txnAt).toEqual(TS);
    expect(textAutoApprove(e)).toBe(false);
  });

  it('"petrol 500 cash" → cash mode', () => {
    const e = P('petrol 500 cash');
    expectEntry(e, { amountPaise: 50000, mode: 'cash', partyName: null });
    expect(e.flags).toContain('DIRECTION_GUESSED');
  });

  it('"₹1,23,456.50 received from anand" → Indian grouping + decimals', () => {
    const e = P('₹1,23,456.50 received from anand');
    expectEntry(e, { amountPaise: 12345650, direction: 'inflow', partyName: 'Anand', flags: [] });
    expect(textAutoApprove(e)).toBe(true);
  });

  it('western grouping', () => {
    expect(P('paid 1,234,567 to builder').amountPaise).toBe(123456700);
  });

  it('"rs.250/- auto" → ₹250, no trailing party without a leading word', () => {
    const e = P('rs.250/- auto');
    expectEntry(e, { amountPaise: 25000, partyName: null });
  });

  it('rs / inr / rupees markers', () => {
    expect(P('paid rs 750 to ravi').amountPaise).toBe(75000);
    expect(P('INR 1200 received').amountPaise).toBe(120000);
    expect(P('600 rupees kuduthen').amountPaise).toBe(60000);
    expect(P('40rs tea').amountPaise).toBe(4000);
  });

  it('"salary 12k suresh" → ₹12,000 with trailing name', () => {
    const e = P('salary 12k suresh');
    expectEntry(e, { amountPaise: 1200000, partyName: 'Suresh', direction: 'outflow' });
    expect(e.flags).toContain('DIRECTION_GUESSED');
  });

  it('1.5k / 2 lakh / 2 lakhs / 1.2L / 1 cr', () => {
    expect(P('paid 1.5k').amountPaise).toBe(150000);
    expect(P('paid 2 lakh').amountPaise).toBe(20000000);
    expect(P('paid 2 lakhs').amountPaise).toBe(20000000);
    expect(P('paid 1.2L').amountPaise).toBe(12000000);
    expect(P('received 1 cr').amountPaise).toBe(1000000000);
    expect(P('received 3 lacs').amountPaise).toBe(30000000);
  });

  it('"2 lakh hdfc rtgs to supplier"', () => {
    const e = P('2 lakh hdfc rtgs to supplier');
    expectEntry(e, {
      amountPaise: 20000000,
      direction: 'outflow',
      mode: 'bank',
      bankHint: { bankName: 'hdfc', last4: null },
      // "supplier" is a role, not a name: no particular party is named.
      partyName: null,
      flags: [],
    });
  });

  it('"25000 cr" means credited, not crore', () => {
    const e = P('25000 cr sbi');
    expectEntry(e, { amountPaise: 2500000, direction: 'inflow' });
    expect(e.flags).not.toContain('AMOUNT_RANGE');
  });

  it('"paid 500 and 700 to ravi" → MULTI_AMOUNT, largest kept, still an entry', () => {
    const e = P('paid 500 and 700 to ravi');
    expectEntry(e, { isEntry: true, amountPaise: 70000, partyName: 'Ravi' });
    expect(e.flags).toContain('MULTI_AMOUNT');
    expect(textAutoApprove(e)).toBe(false);
  });

  it('the same amount repeated is one amount', () => {
    const e = P('paid 500 to ravi, 500 cash');
    expect(e.flags).not.toContain('MULTI_AMOUNT');
    expect(e.amountPaise).toBe(50000);
  });

  it('currency-marked amount wins over bare counts', () => {
    const e = P('paid rs 450 for 2 bags to ravi');
    expect(e.amountPaise).toBe(45000);
    expect(e.flags).not.toContain('MULTI_AMOUNT');
  });

  it('AMOUNT_RANGE for > ₹10 crore and for zero', () => {
    expect(P('received 25 crore').flags).toContain('AMOUNT_RANGE');
    const z = P('paid 0 to ravi');
    expect(z.flags).toContain('AMOUNT_RANGE');
    expect(textAutoApprove(z)).toBe(false);
  });
});

describe('parseTextEntry: not entries', () => {
  it.each(['hi', 'ok sir', 'meeting at 10:30', 'call 9876543210', 'call +91 98765 43210', 'Good morning 🙏', '', 'see you at 5pm'])(
    '%j → isEntry false',
    (body) => {
      const e = P(body);
      expect(e.isEntry).toBe(false);
      expect(e.amountPaise).toBeNull();
      expect(e.confidence).toBe(0);
      expect(textAutoApprove(e)).toBe(false);
    },
  );

  it('12-digit UTRs and ref numbers are not amounts', () => {
    const e = P('paid 1500 to ravi utr 330198765432');
    expect(e.amountPaise).toBe(150000);
    expect(e.flags).not.toContain('MULTI_AMOUNT');
    expect(P('ref no 55667788 paid 900').amountPaise).toBe(90000);
  });

  it('times are not amounts', () => {
    const e = P('paid 800 to ravi at 10:30 am');
    expect(e.amountPaise).toBe(80000);
    expect(e.flags).not.toContain('MULTI_AMOUNT');
  });
});

describe('parseTextEntry: direction', () => {
  it('"recd 25000 from kovai traders neft"', () => {
    const e = P('recd 25000 from kovai traders neft');
    expectEntry(e, { amountPaise: 2500000, direction: 'inflow', mode: 'bank', partyName: 'Kovai Traders', flags: [] });
    expect(textAutoApprove(e)).toBe(true);
  });

  it('"paid 500 to Ravi gpay"', () => {
    const e = P('paid 500 to Ravi gpay');
    expectEntry(e, { amountPaise: 50000, direction: 'outflow', mode: 'upi', partyName: 'Ravi', flags: [] });
    expect(textAutoApprove(e)).toBe(true);
  });

  it('"got 2000 from kumar phonepe" → inflow upi', () => {
    expectEntry(P('got 2000 from kumar phonepe'), { direction: 'inflow', mode: 'upi', partyName: 'Kumar' });
  });

  it('strong verb beats weak preposition: "received 3000 to sbi"', () => {
    expectEntry(P('received 3000 to sbi account'), { direction: 'inflow' });
  });

  it('keyword matching is case-insensitive and word-bounded', () => {
    expectEntry(P('PAID 300 TO RAVI'), { direction: 'outflow', partyName: 'Ravi' });
    // "credited" ≠ "credit" partial issues; "topup" must not match "to"
    expect(P('topup 300').flags).toContain('DIRECTION_GUESSED');
  });

  it('a tie is guessed (outflow)', () => {
    const e = P('received 500 paid 500');
    expect(e.direction).toBe('outflow');
    expect(e.flags).toContain('DIRECTION_GUESSED');
  });

  it('custom firm rules replace the defaults', () => {
    const e = parseTextEntry('500 varavu', TS, { inflow: ['varavu'] });
    expect(e.direction).toBe('inflow');
    const f = parseTextEntry('500 aayiduchu', TS, { outflow: ['aayiduchu'] });
    expectEntry(f, { direction: 'outflow', flags: [] });
  });

  it('DEFAULT_TEXT_RULES carries the documented keywords', () => {
    for (const w of ['received', 'got', 'credit', 'cr', 'from', 'collected', 'recd', 'rcvd', 'vandhuchu', 'vanthuchu'])
      expect(DEFAULT_TEXT_RULES.inflow).toContain(w);
    for (const w of ['paid', 'spent', 'sent', 'to', 'debit', 'dr', 'kuduthen', 'bill', 'gave'])
      expect(DEFAULT_TEXT_RULES.outflow).toContain(w);
  });
});

describe('parseTextEntry: Tanglish', () => {
  it('"500 kuduthen murugan ku cash"', () => {
    const e = P('500 kuduthen murugan ku cash');
    expectEntry(e, { amountPaise: 50000, direction: 'outflow', mode: 'cash', partyName: 'Murugan', flags: [] });
  });

  it('"15000 vandhuchu from selvam"', () => {
    expectEntry(P('15000 vandhuchu from selvam'), { amountPaise: 1500000, direction: 'inflow', partyName: 'Selvam', flags: [] });
  });

  it('"selvam kitta 8000 vanthuchu gpay"', () => {
    expectEntry(P('selvam kitta 8000 vanthuchu gpay'), { direction: 'inflow', mode: 'upi', partyName: 'Selvam' });
  });

  it('"ninnaiku 2k current bill katti"', () => {
    const e = P('ninnaiku 2k current bill katti');
    expectEntry(e, { amountPaise: 200000, direction: 'outflow' });
    expect(e.txnAt).toEqual(d('2026-11-19T00:00:00'));
  });

  it('"nethu kadai ku 1200 kuduthen"', () => {
    const e = P('nethu kadai ku 1200 kuduthen');
    expectEntry(e, { amountPaise: 120000, direction: 'outflow', partyName: 'Kadai' });
    expect(e.txnAt).toEqual(d('2026-11-19T00:00:00'));
  });

  it('"rent 15k anupunen owner ku"', () => {
    expectEntry(P('rent 15k anupunen owner ku'), { amountPaise: 1500000, direction: 'outflow', partyName: 'Owner' });
  });
});

describe('parseTextEntry: mode and bank hints', () => {
  it.each([
    ['paid 300 google pay', 'upi'],
    ['paid 300 paytm', 'upi'],
    ['paid 300 bhim', 'upi'],
    ['paid 3000 card', 'card'],
    ['3000 pos swipe', 'card'],
    ['paid 3000 imps', 'bank'],
    ['paid 3000 cheque', 'bank'],
    ['paid 3000', 'unknown'],
  ])('%j → %s', (body, mode) => {
    expect(P(body).mode).toBe(mode);
  });

  it('"12/11 paid 3000 rent sbi xx4417"', () => {
    const e = P('12/11 paid 3000 rent sbi xx4417');
    expectEntry(e, {
      amountPaise: 300000,
      direction: 'outflow',
      mode: 'bank',
      bankHint: { bankName: 'sbi', last4: '4417' },
      partyName: 'Rent',
      flags: [],
    });
    expect(e.txnAt).toEqual(d('2026-11-12T00:00:00'));
  });

  it('a/c 1234 and ac no 123456789 give last4, never an amount', () => {
    const a = P('received 5000 in a/c 1234');
    expectEntry(a, { amountPaise: 500000, bankHint: { bankName: null, last4: '1234' } });
    expect(a.flags).not.toContain('MULTI_AMOUNT');
    const b = P('paid 700 from ac no 50100123456789 icici');
    expectEntry(b, { amountPaise: 70000, bankHint: { bankName: 'icici', last4: '6789' } });
  });

  it('multi-word bank names', () => {
    expect(P('paid 900 indian bank').bankHint?.bankName).toBe('indian');
    expect(P('paid 900 state bank of india').bankHint?.bankName).toBe('sbi');
    expect(P('paid 900 city union').bankHint?.bankName).toBe('cub');
    expect(P('paid 900 kvb neft').bankHint?.bankName).toBe('kvb');
  });

  it('"yes" alone is not Yes Bank', () => {
    expect(P('yes paid 900 to ravi').bankHint).toBeNull();
  });
});

describe('parseTextEntry: dates', () => {
  it('"yesterday paid 1.5k electricity"', () => {
    const e = P('yesterday paid 1.5k electricity');
    expectEntry(e, { amountPaise: 150000, direction: 'outflow', partyName: 'Electricity', flags: [] });
    expect(e.txnAt).toEqual(d('2026-11-19T00:00:00'));
  });

  it('today keeps the message timestamp', () => {
    expect(P('today paid 100 tea').txnAt).toEqual(TS);
  });

  it('"12-11-2026" full date', () => {
    const e = P('12-11-2026 received 4000 from anand');
    expect(e.txnAt).toEqual(d('2026-11-12T00:00:00'));
    expect(e.amountPaise).toBe(400000);
  });

  it('"12 Nov" and "12th nov"', () => {
    expect(P('12 Nov paid 600 to ravi').txnAt).toEqual(d('2026-11-12T00:00:00'));
    const e = P('paid 600 to ravi on 12th nov');
    expect(e.txnAt).toEqual(d('2026-11-12T00:00:00'));
    expect(e.amountPaise).toBe(60000);
    expect(e.partyName).toBe('Ravi');
  });

  it('day-first: 3/4 is 3 April', () => {
    expect(P('3/4 paid 100').txnAt).toEqual(d('2026-04-03T00:00:00'));
  });

  it('missing year landing > 10 days ahead → previous year', () => {
    const ts = d('2026-01-05T10:00:00');
    const e = P('28/12 paid 5000 rent', ts);
    expect(e.txnAt).toEqual(d('2025-12-28T00:00:00'));
    expect(e.flags).not.toContain('DATE_FUTURE');
  });

  it('a near-future date stays in this year and is flagged DATE_FUTURE', () => {
    const e = P('25/11 paid 5000 rent');
    expect(e.txnAt).toEqual(d('2026-11-25T00:00:00'));
    expect(e.flags).toContain('DATE_FUTURE');
    expect(textAutoApprove(e)).toBe(false);
  });

  it('explicit future year → DATE_FUTURE', () => {
    expect(P('paid 500 on 10-01-2027').flags).toContain('DATE_FUTURE');
  });

  it('tomorrow-ish (within 1 day) is not future', () => {
    expect(P('21/11 paid 500 to ravi').flags).not.toContain('DATE_FUTURE');
  });

  it('a year-looking number after a month stays an amount', () => {
    const e = P('12 nov 5000 paid to ravi');
    expect(e.amountPaise).toBe(500000);
    expect(e.txnAt).toEqual(d('2026-11-12T00:00:00'));
  });

  it('dates are interpreted in Asia/Kolkata', () => {
    // 20 Nov 00:30 IST is still 19 Nov in UTC
    const ts = d('2026-11-20T00:30:00');
    expect(P('yesterday paid 100', ts).txnAt).toEqual(d('2026-11-19T00:00:00'));
  });

  it('two different dates → DATE_GUESSED', () => {
    expect(P('12/11 paid 500 for 14/11').flags).toContain('DATE_GUESSED');
  });
});

describe('parseTextEntry: confidence', () => {
  it('clean entries score higher than guessed ones', () => {
    const clean = P('paid 500 to Ravi gpay').confidence;
    const guessed = P('tea 40').confidence;
    const multi = P('paid 500 and 700 to ravi').confidence;
    expect(clean).toBeGreaterThan(0.9);
    expect(guessed).toBeLessThan(clean);
    expect(multi).toBeLessThan(clean);
    for (const c of [clean, guessed, multi]) {
      expect(c).toBeGreaterThanOrEqual(0);
      expect(c).toBeLessThanOrEqual(1);
    }
  });
});

describe('requests are not payments', () => {
  const at = new Date('2026-12-04T05:19:52Z');
  it.each(['Send me 10,000', 'pls pay 500 today', 'can you transfer 2000?', 'need 1500'])('%s → flagged, not auto-approved', (m) => {
    const e = parseTextEntry(m, at);
    expect(e.flags).toContain('LOOKS_LIKE_REQUEST');
    expect(textAutoApprove(e)).toBe(false);
  });
  it.each(['paid 10,000 to Ravi', 'sent 500 gpay', 'received 2000 from Mani'])('%s → still a clean entry', (m) => {
    expect(parseTextEntry(m, at).flags).not.toContain('LOOKS_LIKE_REQUEST');
  });
});

describe('"need to pay …": the name is who it is owed to, never the verb', () => {
  it.each([
    ['need to pay 120 to ram traders', 'Ram Traders'],
    ['need to pay ram traders 120', 'Ram Traders'],
    ['have to give 500 to Ravi', 'Ravi'],
    ['to pay 500 to Ravi', 'Ravi'],
    ['need to receive 700 from Kumar', 'Kumar'],
    ['need to pay 120', null],
    ['paid 120 to ram traders', 'Ram Traders'],
  ])('%s', (text, party) => {
    expect(parseTextEntry(text, new Date('2026-12-28T05:00:00Z')).partyName).toBe(party);
  });
});
