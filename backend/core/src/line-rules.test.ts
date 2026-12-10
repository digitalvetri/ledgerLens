import { describe, expect, it } from 'vitest';
import { cashTransferKind } from './line-rules';

const out = (narration: string) => cashTransferKind({ narration, debitPaise: 2_000_000, creditPaise: 0 });

describe('cashTransferKind — cash withdrawn by a self cheque', () => {
  it('reads the bank wordings of a self-cheque withdrawal as cash in hand', () => {
    for (const n of ['CHQ WDL SELF 000231', 'CHEQUE WITHDRAWAL BY SELF 112', 'SELF WDL CHQ 4410', 'WDL SELF']) expect(out(n)).toBe('withdrawal');
  });
  it('does not take a transfer to the client\'s own other account, or a payment to a party, as cash', () => {
    for (const n of ['IMPS SELF TRANSFER TO HDFC XX1234', 'NEFT DR SELF A/C 5521', 'CHQ PAID 000232 GANAPATHY FURNITURE']) expect(out(n)).toBeNull();
  });
});
