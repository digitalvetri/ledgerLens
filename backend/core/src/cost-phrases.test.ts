import { expect, it } from 'vitest';
import { costSaid, isOnlyCost } from './cost-phrases';

it.each([['late fee for gst', 'Penalty & Late Fees'], ['shop insurance renewal', 'Insurance'], ['printing machine service', 'Repairs & Maintenance'], ['flex banner', 'Printing & Stationery'], ['jcb hire', 'Hire Charges'], ['raw material cotton', 'Purchases']])('"%s" → %s', (t, want) => expect(costSaid(t)?.name).toBe(want));
// An advance, a loan, a refund or a balance is on someone's account, whatever it was for.
it.each(['advance for painting work', 'insurance refund', 'car loan', 'printing balance', 'blah zork', ''])('"%s" is not a cost here', (t) => expect(costSaid(t)).toBeNull());
it('the words of a name say nothing of the cost', () => {
  expect(costSaid('paid to Star Printing', 'Star Printing')).toBeNull();
  expect(isOnlyCost('Wifi')).toBe(true);
  expect(isOnlyCost('Star Insurance')).toBe(false);
  expect(isOnlyCost('Ravi')).toBe(false);
});
