import { describe, expect, it } from 'vitest';
import { captionChecks, interpretCaption } from './caption';
import { parseTextEntry } from './text-entry';

// Natural-language captions and typed messages: informal English, short forms, Tamil transliteration, any word order.
// General rules only — the client's name here is just the test's own client.
const companies = [{ name: 'Sowndarya Vadavalli CVS', own: true }, { name: 'Kovai Mills', own: false }];
const read = (s: string) => interpretCaption(s, companies)!;
const at = new Date('2026-12-10T10:00:00+05:30');
const text = (s: string) => parseTextEntry(s, at, undefined, 'Asia/Kolkata');

describe('caption: natural language', () => {
  it('"Expenses Client Sowndarya Vadavalli CVS advance to plumber Shanmugam 5000rs"', () => {
    expect(read('Expenses Client Sowndarya Vadavalli CVS advance to plumber Shanmugam 5000rs')).toMatchObject({
      company: 'Sowndarya Vadavalli CVS',
      otherCompany: null,
      party: 'Shanmugam',
      role: 'plumber',
      advance: true,
      direction: 'out',
      amountPaise: 500_000,
      head: null, // an advance is not an expense head
      purpose: 'advance',
    });
  });

  it('the client named by part of its name or its short form', () => {
    expect(read('CVS advance plumber 5000')).toMatchObject({ company: 'Sowndarya Vadavalli CVS', advance: true, role: 'plumber', party: null, amountPaise: 500_000 });
    const r = read('Expenses Sowndarya Vadavalli paid Shanmugam 5000 cash');
    expect(r).toMatchObject({ company: 'Sowndarya Vadavalli CVS', party: 'Shanmugam', direction: 'out', mode: 'cash', amountPaise: 500_000 });
    expect(r.names).toEqual(['Shanmugam', 'Sowndarya Vadavalli CVS']);
  });

  it('role words are kept apart from the name', () => {
    expect(read('paid 5000 to plumber shanmugam')).toMatchObject({ party: 'Shanmugam', role: 'plumber', direction: 'out' });
    expect(read('received 25000 from customer')).toMatchObject({ party: null, role: 'customer', direction: 'in', amountPaise: 2_500_000 });
  });

  it('transfer / mode words', () => {
    expect(read('bank transfer to Kumar traders 15000')).toMatchObject({ party: 'Kumar Traders', direction: 'out', mode: 'bank', amountPaise: 1_500_000 });
    expect(read('office rent paid through bank')).toMatchObject({ head: { name: 'Rent' }, direction: 'out', mode: 'bank', amounts: [] });
    expect(read('electricity bill paid 4500')).toMatchObject({ head: { name: 'Electricity' }, direction: 'out', amountPaise: 450_000 });
  });

  it('staff / salary advance is an advance, not salary', () => {
    expect(read('staff salary advance 3000')).toMatchObject({ advance: true, staff: true, head: null, amountPaise: 300_000 });
  });

  it('Tamil transliteration: "Shanmugam ku advance kuduthom 5000"', () => {
    expect(read('Shanmugam ku advance kuduthom 5000')).toMatchObject({ party: 'Shanmugam', direction: 'out', advance: true, amountPaise: 500_000 });
  });

  it('caption vs attachment: the caption person agrees with a bank name sharing a word; a conflict is held', () => {
    const intent = read('advance to plumber Shanmugam 5000');
    expect(captionChecks(intent, { amountPaise: 500_000, direction: 'outflow', parties: ['SHANMUGAM K'] }).flags).toEqual([]);
    expect(captionChecks(intent, { amountPaise: 450_000, direction: 'outflow', parties: ['SHANMUGAM K'] }).flags).toContain('CAPTION_AMOUNT_MISMATCH');
    expect(captionChecks(intent, { amountPaise: 500_000, direction: 'outflow', parties: ['Kumar Traders'] }).flags).toContain('CAPTION_PARTY_MISMATCH');
  });
});

describe('typed message (no attachment): natural language', () => {
  it.each([
    ['paid 5000 to plumber shanmugam', 500_000, 'outflow', 'Shanmugam'],
    ['Expenses Sowndarya Vadavalli paid Shanmugam 5000 cash', 500_000, 'outflow', 'Shanmugam'],
    ['bank transfer to Kumar traders 15000', 1_500_000, 'outflow', 'Kumar Traders'],
    ['received 25000 from customer', 2_500_000, 'inflow', null],
    ['electricity bill paid 4500', 450_000, 'outflow', null],
    ['Shanmugam ku advance kuduthom 5000', 500_000, 'outflow', 'Shanmugam'],
  ])('%s', (msg, amount, direction, party) => {
    const e = text(msg);
    expect(e).toMatchObject({ isEntry: true, amountPaise: amount, direction, partyName: party });
    expect(e.flags).not.toContain('DIRECTION_GUESSED');
  });

  it('no direction word → entry kept, direction flagged for Review (never silently guessed)', () => {
    expect(text('staff salary advance 3000')).toMatchObject({ isEntry: true, amountPaise: 300_000, flags: ['DIRECTION_GUESSED'] });
  });

  it('no amount → not an entry by amount (parse-text keeps it as a held entry waiting for the amount)', () => {
    expect(text('office rent paid through bank')).toMatchObject({ isEntry: false, amountPaise: null });
  });
});

describe('caption: own company named without its version number or run together', () => {
  it('"Digitalvetri" for "Digitalvetri 2.0" is the books, not the purpose', () => {
    const i = interpretCaption('Digitalvetri to kovai company rs.5000', [{ name: 'Digitalvetri 2.0', own: true }])!;
    expect(i.company).toBe('Digitalvetri 2.0');
    expect(i.purpose).toBeNull();
    expect(i.party).toBe('Kovai Company');
  });
  it('"Digitalvetri" for "Digital Vetri Pvt Ltd" is the books', () => {
    const i = interpretCaption('Digitalvetri paid Ravi 2000 for rent', [{ name: 'Digital Vetri Pvt Ltd', own: true }])!;
    expect(i.company).toBe('Digital Vetri Pvt Ltd');
    expect(i.purpose).not.toMatch(/digitalvetri/);
  });
});
