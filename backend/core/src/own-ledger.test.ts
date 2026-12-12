import { describe, expect, it } from 'vitest';
import { ownLedger } from './own-ledger';

const E = 'Indirect Expenses', I = 'Indirect Incomes';
const books = [
  { name: 'Interest Received', under: I }, { name: 'Interest on Term Loan', under: E }, { name: 'Electricity Charges', under: E },
  { name: 'Office Rent', under: E }, { name: 'Loss on Sale of Fixed Assets', under: E }, { name: 'Security Deposit - Office Rent', under: 'Current Assets' },
];

describe("a standard head uses the client's own ledger for it", () => {
  it('finds the usual other names', () => {
    const at = (name: string, under: string) => ownLedger({ name, under }, books).name;
    expect(at('Bank Interest', I)).toBe('Interest Received');
    expect(at('Interest on Loan', E)).toBe('Interest on Term Loan');
    expect(at('Electricity', E)).toBe('Electricity Charges');
    expect(at('Rent', E)).toBe('Office Rent');
    expect(at('Loss on Sale of Assets', E)).toBe('Loss on Sale of Fixed Assets');
  });
  it('keeps the standard head when there is no clear match', () => {
    const rent = { name: 'Rent', under: E };
    expect(ownLedger(rent, undefined)).toBe(rent);
    expect(ownLedger({ name: 'Interest Paid', under: E }, books).name).toBe('Interest Paid'); // income and loan interest are not it
    expect(ownLedger({ name: 'Salary', under: E }, [{ name: 'Salary Payable', under: 'Current Liabilities' }]).name).toBe('Salary');
    expect(ownLedger(rent, [{ name: 'Office Rent', under: E }, { name: 'Rent Paid', under: E }])).toBe(rent); // two: never guessed
    expect(ownLedger(rent, [...books, { name: 'RENT', under: E }])).toBe(rent); // the standard name is there: unchanged
  });
});
