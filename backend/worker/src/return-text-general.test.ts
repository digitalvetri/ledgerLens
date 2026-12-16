import { describe, expect, it } from 'vitest';
import { gstr1Totals, rentTdsOnChallan } from './processors/return-text';

describe('totals and sections printed on returns and challans', () => {
  it('GSTR-1 totals and document count', () => {
    expect(gstr1Totals([['Total Liability (Outward supplies other than Reverse charge)', '1,000.00', '0.00', '90.00', '90.00', '0.00'], ['Net issued documents', '12', 'All Documents']]))
      .toEqual({ taxablePaise: 100000, igstPaise: 0, cgstPaise: 9000, sgstPaise: 9000, documents: 12 });
    expect(gstr1Totals([['Nothing here']])).toBeNull();
  });
  it('TDS under the rent section only', () => {
    expect(rentTdsOnChallan([['1', 'Rent other than machinery', '393(1)', '1009', '₹ 2,500', '₹ 0', '₹ 2,500'], ['2', 'Any sum for carrying out work', '1024', '₹ 990', '₹ 0']])).toBe(250000);
    expect(rentTdsOnChallan([['1', 'Fees for professional services', '194J', '₹ 990']])).toBeNull();
  });
});
