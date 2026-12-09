import { describe, expect, it } from 'vitest';
import { compareWithClientList, partyKey } from '../ui-auditos/lib/clientListCompare';

describe("compareWithClientList (Books → Payables / Receivables vs the client's list)", () => {
  it('pairs names loosely and sorts problems first', () => {
    const rows = compareWithClientList(
      [
        { name: 'M/s. Taj Steels Pvt Ltd', paise: 57_012_79 },
        { name: 'Chennai Print Hub', paise: 15_340_00 },
        { name: 'Star Traders', paise: 10_000_00 },
      ],
      [
        { ledger_id: 'l1', ledger_name: 'TAJ STEELS', total_paise: 57_012_50 }, // within ₹1 → agrees
        { ledger_id: 'l2', ledger_name: 'Star Traders', total_paise: 8_000_00 },
        { ledger_id: 'l3', ledger_name: 'V.G.K. Steels', total_paise: 5_000_00 },
        { ledger_id: 'l4', ledger_name: 'Zero Ltd', total_paise: 0 },
      ],
    );
    expect(rows.map((r) => [r.name, r.state, r.diffPaise])).toEqual([
      ['Star Traders', 'differs', 2_000_00],
      ['Chennai Print Hub', 'not_in_books', 15_340_00],
      ['V.G.K. Steels', 'not_on_list', -5_000_00],
      ['TAJ STEELS', 'agrees', 0],
    ]);
    expect(rows.find((r) => r.name === 'TAJ STEELS')?.ledgerId).toBe('l1');
  });

  it('an advance on the list does not agree with the same amount owed in Books', () => {
    const [r] = compareWithClientList([{ name: 'Mumbai Cloud', paise: -20_000_00 }], [{ ledger_id: 'm', ledger_name: 'Mumbai Cloud', total_paise: 20_000_00 }]);
    expect([r.state, r.diffPaise]).toEqual(['differs', -40_000_00]);
    const [same] = compareWithClientList([{ name: 'Mumbai Cloud', paise: -20_000_00 }], [{ ledger_id: 'm', ledger_name: 'Mumbai Cloud', total_paise: -20_000_00 }]);
    expect(same.state).toBe('agrees');
  });

  it('an empty Books lists every row as not in Books', () => {
    const rows = compareWithClientList([{ name: 'A', paise: 100_00 }], []);
    expect(rows).toEqual([expect.objectContaining({ state: 'not_in_books', booksPaise: null, diffPaise: 100_00 })]);
  });

  it('partyKey drops M/s, company words and punctuation', () => {
    expect(partyKey('M/s. Kumar Yarns (P) Ltd.')).toBe(partyKey('KUMAR YARNS P'));
  });
});
