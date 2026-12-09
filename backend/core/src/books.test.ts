import { describe, expect, it } from 'vitest';
import { assignAccount, last4Of, normalizeBankName, type BookAccount } from './books';

const CASH: BookAccount = { id: 'cash', kind: 'cash', bankName: null, accountMasked: null, last4: null };
const SBI: BookAccount = { id: 'sbi1', kind: 'bank', bankName: 'State Bank of India', accountMasked: 'XXXXXX4417', last4: '4417' };
const HDFC: BookAccount = { id: 'hdfc1', kind: 'bank', bankName: 'HDFC Bank', accountMasked: '50100XXXX1234', last4: null };
const HDFC2: BookAccount = { id: 'hdfc2', kind: 'bank', bankName: 'HDFC', accountMasked: 'XX9876', last4: '9876' };
const ICICI_OLD: BookAccount = { id: 'icici-old', kind: 'bank', bankName: 'ICICI Bank Ltd', accountMasked: 'XX5555', last4: '5555', archived: true };
const ALL = [CASH, SBI, HDFC, HDFC2, ICICI_OLD];

describe('last4Of', () => {
  it('extracts the last 4 digits from masked strings', () => {
    expect(last4Of('XXXXXX4417')).toBe('4417');
    expect(last4Of('A/c ****1234')).toBe('1234');
    expect(last4Of('50100123456789')).toBe('6789');
    expect(last4Of('4417')).toBe('4417');
  });
  it('null for too few digits or empty', () => {
    expect(last4Of('XX12')).toBeNull();
    expect(last4Of('')).toBeNull();
    expect(last4Of(null)).toBeNull();
    expect(last4Of(undefined)).toBeNull();
  });
});

describe('normalizeBankName', () => {
  it.each([
    ['State Bank of India', 'sbi'],
    ['SBI', 'sbi'],
    ['HDFC Bank', 'hdfc'],
    ['ICICI Bank Ltd', 'icici'],
    ['Axis', 'axis'],
    ['Axis Bank Limited', 'axis'],
    ['Kotak Mahindra Bank', 'kotak'],
    ['Bank of India', 'boi'],
    ['Indian Bank', 'indian'],
    ['Indian Overseas Bank', 'iob'],
    ['Bank of Baroda', 'bob'],
    ['Union Bank of India', 'union'],
    ['Punjab National Bank', 'pnb'],
    ['Karur Vysya Bank', 'kvb'],
    ['City Union Bank Ltd', 'cub'],
    ['Tamilnad Mercantile Bank', 'tmb'],
    ['Yes Bank', 'yes'],
    ['Saraswat Co-op Bank', 'saraswat co op'],
  ])('%j → %s', (input, out) => {
    expect(normalizeBankName(input)).toBe(out);
  });
  it('null for empty input', () => {
    expect(normalizeBankName(null)).toBeNull();
    expect(normalizeBankName('  ')).toBeNull();
    expect(normalizeBankName('Bank')).toBeNull();
  });
});

describe('assignAccount', () => {
  it('(1) text says cash → cash account', () => {
    expect(assignAccount({ direction: 'outflow', textMode: 'cash' }, ALL)).toBe('cash');
  });

  it('(1) bill pay_mode cash → cash account, even with a bank hint', () => {
    expect(assignAccount({ direction: 'outflow', payMode: 'cash', bankHint: { bankName: 'sbi', last4: '4417' } }, ALL)).toBe('cash');
  });

  it('(1) cash but the client has no cash account → null', () => {
    expect(assignAccount({ direction: 'outflow', textMode: 'cash' }, [SBI])).toBeNull();
  });

  it('(2) outflow uses the payer (own) masked account', () => {
    expect(assignAccount({ direction: 'outflow', payerAccountMasked: 'XXXX4417', payeeAccountMasked: 'XXXX1234' }, ALL)).toBe('sbi1');
  });

  it('(2) inflow uses the payee (own) masked account', () => {
    expect(assignAccount({ direction: 'inflow', payerAccountMasked: 'XXXX4417', payeeAccountMasked: 'XXXX1234' }, ALL)).toBe('hdfc1');
  });

  it('(2) counterparty last4 is ignored for known directions', () => {
    expect(assignAccount({ direction: 'outflow', payeeAccountMasked: 'XXXX4417' }, ALL)).toBeNull();
  });

  it('(2) unknown direction looks at both sides', () => {
    expect(assignAccount({ direction: 'unknown', payeeAccountMasked: 'XX9876' }, ALL)).toBe('hdfc2');
  });

  it('(2) account last4 is derived from accountMasked when last4 is empty', () => {
    expect(assignAccount({ direction: 'outflow', bankHint: { bankName: null, last4: '1234' } }, ALL)).toBe('hdfc1');
  });

  it('(2) text bankHint.last4 matches', () => {
    expect(assignAccount({ direction: 'outflow', textMode: 'bank', bankHint: { bankName: 'sbi', last4: '4417' } }, ALL)).toBe('sbi1');
  });

  it('(2) archived accounts never match', () => {
    expect(assignAccount({ direction: 'outflow', payerAccountMasked: 'XX5555' }, ALL)).toBeNull();
  });

  it('(2) own side beats the hint', () => {
    expect(
      assignAccount({ direction: 'outflow', payerAccountMasked: 'XX9876', bankHint: { bankName: null, last4: '4417' } }, ALL),
    ).toBe('hdfc2');
  });

  it('(2) same last4 on two accounts is narrowed by bank name', () => {
    const AXIS: BookAccount = { id: 'axis1', kind: 'bank', bankName: 'Axis Bank', accountMasked: 'XX4417', last4: '4417' };
    expect(assignAccount({ direction: 'outflow', payerAccountMasked: 'XX4417', payerBank: 'Axis' }, [SBI, AXIS])).toBe('axis1');
    expect(assignAccount({ direction: 'outflow', payerAccountMasked: 'XX4417' }, [SBI, AXIS])).toBeNull();
  });

  it('(3) bank name matching exactly one account', () => {
    expect(assignAccount({ direction: 'outflow', payerBank: 'State Bank of India' }, ALL)).toBe('sbi1');
    expect(assignAccount({ direction: 'outflow', bankHint: { bankName: 'sbi', last4: null } }, ALL)).toBe('sbi1');
  });

  it('(3) bank name matching two accounts → null', () => {
    expect(assignAccount({ direction: 'outflow', payerBank: 'HDFC Bank' }, ALL)).toBeNull();
  });

  it('(3) inflow uses payee bank, not payer bank', () => {
    expect(assignAccount({ direction: 'inflow', payerBank: 'SBI', payeeBank: 'Axis' }, ALL)).toBeNull();
    expect(assignAccount({ direction: 'inflow', payerBank: 'HDFC', payeeBank: 'SBI' }, ALL)).toBe('sbi1');
  });

  it('(3) archived account with the same name does not count', () => {
    expect(assignAccount({ direction: 'outflow', payerBank: 'ICICI' }, ALL)).toBeNull();
  });

  it('(4) nothing known → null', () => {
    expect(assignAccount({ direction: 'outflow', textMode: 'upi' }, ALL)).toBeNull();
    expect(assignAccount({ direction: 'outflow' }, [])).toBeNull();
  });
});
