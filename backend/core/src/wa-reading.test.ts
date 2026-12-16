/** Own bank named in words, cash drawn for a general use, "(A/c)" after the amount, and NEFT / RTGS references. */
import { describe, expect, it } from 'vitest';
import { captionChecks, interpretCaption, saysMoreThanName } from './caption';
import { isOwnAccountName } from './books';
import { isBankTransferRef } from './utr';
import { splitParticulars } from './cash-book';
import { isOfficeSupply, moreHeadOf } from './expense-heads';
import { parseUpiDate } from './dates';

const accounts = [
  { id: 'p', bankName: 'Pandian Grama Bank', last4: '1111', calledAs: 'Pandian Bank' },
  { id: 's', bankName: 'SBI', last4: '2222', calledAs: null },
];
const read = (m: string) => interpretCaption(m, [{ name: 'Lotus Traders', own: true }], accounts)!;

describe('cash withdrawn', () => {
  it.each(['withdrew 9,000 cash from Pandian bank for site expenses', 'On 3 Oct withdrew 9,000 cash from Pandian bank for office use', 'withdrew 9000 cash from pandian bank'])('%s: bank to cash', (m) => {
    const r = read(m);
    expect(r.acct).toMatchObject({ kind: 'contra', sure: true, contra: { from: 'bank', to: 'cash', fromId: 'p' } });
    expect(r.party).toBeNull();
  });
  it.each(['withdrew 9000 cash from bank for labour', 'withdrew 9000 cash from bank for Ravi', 'withdrew 9000 cash from bank for home expenses'])('%s: still held', (m) =>
    expect(read(m).acct).toMatchObject({ sure: false, hold: ['LEDGER_UNCLEAR'] }));
});

describe('the client\'s own bank is not a person', () => {
  it('named where a person would be', () => {
    expect(read('Van loan EMI 7,100 auto debited from Pandian bank on 5 Oct')).toMatchObject({ party: null, ownBankName: 'Pandian' });
    expect(read('received 500 from Pandian').party).toBe('Pandian'); // a person of that name
    expect(isOwnAccountName('Pandian', 'from pandian stores', accounts)).toBe(false);
  });
});

it('the client\'s own account a message names', () => {
  expect(read('Cheque received from Arun Stores for old bill 12, deposited in Pandian bank 7,000').accountId).toBe('p');
  expect(read('received 7,000 from Arun Stores').accountId).toBeUndefined();
});

describe('"(A/c)" after the amount', () => {
  it.each([['Expenses: plumbing advance1 to plumber Murugan -4,000/-(A/c)', 'Murugan'], ['advance to Murugan 4000 a/c', 'Murugan'], ['paid to Murugan C 4000 (A/c)', 'Murugan C']])('%s', (m, name) => {
    const r = read(m);
    expect(r.party).toBe(name);
    expect(r.purpose ?? '').not.toMatch(/\bc\b.*\bac\b|\ba c\b/);
    expect(captionChecks(r, { amountPaise: 400_000, direction: 'outflow', parties: ['Murugan C'] }).flags).toEqual([]);
  });
});

it('a bank\'s own transfer reference', () => {
  for (const ok of ['SBIN525123456789', 'HDFCR52026110312345678', 'N308261234567890']) expect(isBankTransferRef(ok)).toBe(true);
  for (const no of ['330198765432', '33019876543', 'RAVI', 'REFERENCE12', null]) expect(isBankTransferRef(no)).toBe(false);
});

it('a name with a place or the work around it is the printed name; a business is not its owner', () => {
  expect(read('received from new client Kavya Mohan 5000').party).toBe('Kavya Mohan');
  expect(read('received from New Star Agencies 5000').party).toBe('New Star Agencies');
  expect(saysMoreThanName('New Kavya Mohan', 'Kavya Mohan')).toBe(true);
  expect(saysMoreThanName('Kavya Mohan Saibaba Colony', 'KAVYA MOHAN')).toBe(true);
  expect(saysMoreThanName('Murugan Hardware', 'Murugan')).toBe(false);
  expect(saysMoreThanName('Murugan Hardware', 'Murugan K')).toBe(false);
});

it('the last digits after an account\'s name are part of the name, not an amount', () => {
  const i = read('Own transfer from Pandian bank 1111 to SBI bank 2222 - 60,000/-')!;
  expect(i.amounts).toEqual([6000000]);
  expect(i.acct?.contra).toMatchObject({ from: 'bank', to: 'bank', fromId: 'p', toId: 's' });
});

it('a purchase caption on a payment proof is the payment to that supplier; with no proof it is still asked', () => {
  const i = read('Asset purchase: welding machine from City Tools -9,000/-(A/c)')!;
  expect(i.acct?.hold).toEqual(['LEDGER_UNCLEAR']);
  const o = captionChecks(i, { amountPaise: 900000, direction: 'outflow', parties: ['City Tools'] });
  expect(o.flags).toEqual([]);
  expect(o.acct).toMatchObject({ kind: 'payment', payFor: 'supplier' });
});

it('work done by a tradesperson is labour; an advance stays on the person; a driver is not labour', () => {
  const i = read('Client Lotus villa false ceiling wiring work to electrician Iqbal -5,000/-(A/c)')!;
  expect(i).toMatchObject({ party: 'Iqbal', role: 'electrician' });
  expect(captionChecks(i, { amountPaise: 500000, direction: 'outflow', parties: ['Iqbal'] }).acct).toMatchObject({ kind: 'payment', sure: true, ledger: { name: 'Labour Charges' } });
  expect(read('advance to electrician Iqbal 5000')!.acct?.ledger).toBeUndefined();
  expect(read('paid 900 for van hire to driver Iqbal')!.acct?.ledger).toBeUndefined();
});

it('a city alone is not a person', () => {
  expect(read('Laminates from bangalore')!.party).toBeNull();
  expect(read('Courier - samples to Madurai client, cash')!.party).toBeNull();
  expect(read('received 5000 from Bangalore Garments')!.party).toBe('Bangalore Garments');
});

it('a count is not an amount, and neither is a number stuck to a word', () => {
  expect(read('3 broken chairs returned to Star Furniture')!.amounts).toEqual([]);
  expect(read('plumbing advance1 to plumber Iqbal 4,000')!.amounts).toEqual([400000]);
  expect(read('tea 8 rs')!.amounts).toEqual([800]);
});

it('the expense word is kept when the firm paid has it in its name', () => {
  const i = read('Van insurance one year premium -7,000/-(A/c)')!;
  expect(captionChecks(i, { amountPaise: 700000, direction: 'outflow', parties: ['Good Roads Insurance Agency'] }).purpose).toContain('insurance');
});

it('a lorry or tempo hired is transport; its loan, tax or purchase is not; a hand-written date with gaps is read', () => {
  expect(moreHeadOf(['lorry'])?.name).toBe('Transport Charges');
  expect(moreHeadOf('racks loading and tempo hire'.split(' '))?.name).toBe('Transport Charges');
  expect(moreHeadOf('tempo insurance premium'.split(' '))?.name).toBe('Insurance');
  expect(moreHeadOf(['lorry', 'tax'])).toBeNull();
  expect(read('unloading kooli 700 cash')!.head?.name).toBe('Labour Charges');
  expect(parseUpiDate('05 / 10 / 2026')?.toISOString()).toBe(parseUpiDate('05/10/2026')?.toISOString());
});

it('a firm name alone in a cash book is who was paid; office supplies are an expense unless the client sells them', () => {
  expect(splitParticulars('Lakshmi Traders').party).toBe('Lakshmi Traders');
  expect(splitParticulars('Purchase of stores').party).toBeNull();
  expect(splitParticulars('Tea expenses').party).toBeNull();
  expect(isOfficeSupply('toner cartridge 900', 'Anbu Textiles')).toBe(true);
  expect(isOfficeSupply('toner cartridge 900', 'Anbu Computers')).toBe(false);
});

it('a trade alone is labour; materials, a balance or an advance is not', () => {
  expect(read('Suresh welder 4500')!.acct!.ledger?.name).toBe('Labour Charges');
  expect(read('Suresh welder materials 4500')!.acct!.ledger).toBeUndefined();
  expect(read('Suresh welder advance 4500')!.acct!.ledger).toBeUndefined();
});
