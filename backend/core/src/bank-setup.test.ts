import { describe, expect, it } from 'vitest';
import { readBankSetup } from './bank-setup';

const L = (bank: string | null, last4: string | null, balancePaise: number | null) => ({ kind: 'bank', bank, last4, balancePaise });
const CASH = (balancePaise: number) => ({ kind: 'cash', bank: null, last4: null, balancePaise });

describe('readBankSetup — the client says its banks and balances', () => {
  it('a petty shop: one line each, Tamil words, cash', () => {
    expect(readBankSetup('I have SBI account 4821 and Kaveri bank 7736')).toEqual([L('SBI', '4821', null), L('Kaveri Bank', '7736', null)]);
    expect(readBankSetup('SBI current balance 45,000')).toEqual([L('SBI', null, 4_500_000)]);
    expect(readBankSetup('Kaveri bank balance 1,20,500')).toEqual([L('Kaveri Bank', null, 12_050_000)]);
    expect(readBankSetup('cash in hand 8000')).toEqual([CASH(800_000)]);
    expect(readBankSetup('kaila 3000 irukku')).toEqual([CASH(300_000)]);
    expect(readBankSetup('SBI la 45000 irukku')).toEqual([L('SBI', null, 4_500_000)]);
    expect(readBankSetup('Rs 45,000 balance in SBI')).toEqual([L('SBI', null, 4_500_000)]);
    expect(readBankSetup('balance 12000')).toEqual([L(null, null, 1_200_000)]);
  });

  it('a company: a pasted list of many accounts, two at one bank, overdraft / cash credit in minus, lakh and crore', () => {
    const msg = 'Our bank accounts:\nHDFC current a/c 50200012344821 - 12,40,000\nHDFC CC a/c XX9912 - 35 lakh\nICICI 001205004417 balance 2.5 cr\nAxis savings ending 3301 : 4,500.50\nPetty cash 25,000';
    expect(readBankSetup(msg)).toEqual([
      L('HDFC', '4821', 124_000_000),
      L('HDFC', '9912', -350_000_000),
      L('ICICI', '4417', 2_500_000_000),
      L('Axis Bank', '3301', 450_050),
      CASH(2_500_000),
    ]);
    expect(readBankSetup('HDFC OD balance 3,00,000')).toEqual([L('HDFC', null, -30_000_000)]);
    expect(readBankSetup('SBI 4821 balance 45k and Indian bank 2234 balance 1.2 lakh')).toEqual([L('SBI', '4821', 4_500_000), L('Indian Bank', '2234', 12_000_000)]);
    expect(readBankSetup('my accounts SBI 4821, City Union 1190')).toEqual([L('SBI', '4821', null), L('City Union Bank', '1190', null)]);
    expect(readBankSetup('opening balance SBI 4821 is 60000')).toEqual([L('SBI', '4821', 6_000_000)]);
  });

  it('never a payment, money owed, or chat', () => {
    for (const m of ['paid 2500 to Ravi for rent by gpay', 'balance 5000 due from Ravi', 'received 45000 from Kumar in SBI', 'going to SBI now', 'ok sir',
      'sent 5000 from sbi 4821', 'kaila 500 kuduthen', 'balance amount pending 3000', 'Ravi owes 2000', 'salary 15000 paid cash',
      'i withdrawed 20900 as cash from bank', 'deposited 8100 cash in bank', 'Moved 10004 from SBI savings account to HDFC current account', 'transferred 2008 from HDFC to SBI', 'SBI current to HDFC savings 10000']) {
      expect(readBankSetup(m), m).toBeNull();
    }
  });
});

describe('a balance said in any order', () => {
  it.each([
    ['opening balance city union 500', 'City Union Bank', 50_000],
    ['opening balance city union bank 5000', 'City Union Bank', 500_000],
    ['city union opening balance 500', 'City Union Bank', 50_000],
    ['opening balance 500 city union', 'City Union Bank', 50_000],
    ['opening balance of 2000 in HDFC', 'HDFC', 200_000],
    ['HDFC opening 2000', 'HDFC', 200_000],
    ['openning ballance hdfc 2000', 'HDFC', 200_000],
    ['starting balance hdfc 2000', 'HDFC', 200_000],
    ['Opening Balance - HDFC - 2000', 'HDFC', 200_000],
    ['opening balance: Rs.2000/- hdfc', 'HDFC', 200_000],
    ['hdfc bank la opening balance 2000 irukku', 'Hdfc Bank', 200_000],
    ['opening bal hdfc rs 2,500', 'HDFC', 250_000],
    ['opening balance hdfc 1.5 lakh', 'HDFC', 15_000_000],
    ['i had opening starting balance of 22000 city union bank', 'City Union Bank', 2_200_000],
    ['my opening balance in sbi account 45000', 'SBI', 4_500_000],
  ])('%s', (text, bank, balancePaise) => {
    expect(readBankSetup(text)).toEqual([{ kind: 'bank', bank, last4: null, balancePaise }]);
  });
  it.each(['paid ravi 500 city union', 'balance 500 paid to ravi hdfc', 'tea 20 hdfc', 'balance 5000 due from Ravi hdfc'])('not a balance: %s', (text) => {
    expect(readBankSetup(text)).toBeNull();
  });
  it.each(['opening balance hdfc 2000 and city union 500', 'opening balance hdfc 2000 city union 500', 'opening balance hdfc 2000, city union 500', 'opening balance\nhdfc 2000\ncity union 500'])('two banks: %s', (text) => {
    expect(readBankSetup(text)?.map((l) => [l.bank, l.balancePaise])).toEqual([['HDFC', 200_000], ['City Union Bank', 50_000]]);
  });
  it('cash', () => {
    expect(readBankSetup('opening balance cash 500')).toEqual([{ kind: 'cash', bank: null, last4: null, balancePaise: 50_000 }]);
  });
});
