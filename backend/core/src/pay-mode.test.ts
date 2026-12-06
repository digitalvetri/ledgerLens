import { describe, expect, it } from 'vitest';
import { isCashParty, payModeFromText } from './pay-mode';

describe('payModeFromText', () => {
  it.each([
    ['CASH', 'cash'],
    ['CASH | PAID - CASH | Cash Memo', 'cash'],
    ['Received cash - Paid', 'cash'],
    ['Cash received with thanks', 'cash'],
    ['Paid by GPay', 'upi'],
    ['UPI Ref 412345678901', 'upi'],
    ['PhonePe', 'upi'],
    ['paid to sakthi@okaxis', 'upi'],
    ['NEFT', 'bank_transfer'],
    ['Bank transfer - IMPS', 'bank_transfer'],
    ['Credit card ****1234', 'card'],
    ['Debit Card', 'card'],
    ['Cheque No 004512', 'cheque'],
  ] as const)('%s → %s', (text, mode) => expect(payModeFromText(text)).toBe(mode));

  it.each([
    [''],
    ['Credit 30 days'],
    ['On credit'],
    ['Due within 15 days'],
    ['Balance due'],
    ['Cash / UPI'], // two modes: not guessed
    ['Payment: Cash | Credit 15 days'], // says credit: money has not moved
  ])('%s → null (not guessed)', (text) => expect(payModeFromText(text)).toBeNull());

  it('ignores missing text', () => {
    expect(payModeFromText(undefined, null)).toBeNull();
  });
});

describe('isCashParty', () => {
  it.each(['Walk-in Customer (Cash Sale)', 'Cash Customer', 'CASH', 'Counter sale'])('%s is a cash sale party', (n) => expect(isCashParty(n)).toBe(true));
  it.each(['Kumar Yarns', 'Cashew Traders', 'Bengaluru Style Hub', ''])('%s is not', (n) => expect(isCashParty(n)).toBe(false));
});
