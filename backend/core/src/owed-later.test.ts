import { describe, expect, it } from 'vitest';
import { interpretCaption } from './caption';
import { owedLater } from './owed-later';

const P = 'payable', R = 'receivable';
describe('money still to be paid or received', () => {
  it.each([
    ['need to pay 120 to ram traders', P, 'Ram Traders'],
    ['Need to pay ram traders 120', P, 'Ram Traders'],
    ['i need to give 500 to Ravi', P, 'Ravi'],
    ['we have to pay Rs.1,500/- to Kumar Stores', P, 'Kumar Stores'],
    ['to pay 500 to Ravi', P, 'Ravi'],
    ['yet to pay 700 to ravi', P, 'Ravi'],
    ['i owe ravi 500', P, 'Ravi'],
    ['need to pay 300 to ravi for goods', P, 'Ravi'],
    ['need to pay rent 5000', P, null],
    ['rent need to pay 5000', P, null],
    ['need to pay 120', P, null],
    ['kumar needs to give 500', R, 'Kumar'],
    ['kumar need to pay me 500', R, 'Kumar'],
    ['ram traders has to pay us 1200', R, 'Ram Traders'],
    ['kumar owes me 500', R, 'Kumar'],
    ['need to receive 700 from kumar', R, 'Kumar'],
    ['need to get 700 from kumar stores', R, 'Kumar Stores'],
    ['they need to give 500', R, null],
    ['customer needs to pay 500', R, null],
  ])('%s', (text, side, party) => {
    expect(owedLater(text)).toMatchObject({ side, party });
  });
  it.each(['paid 120 to ram traders', 'pls pay 500 to ravi', 'will pay 700 to Ravi tomorrow', 'can you pay 500?', 'kumar needs to pay 500 to ravi', 'need to repay loan 5000', 'need to pay gst 5000',
    'tea 20', 'purchase of 1000', 'opening balance hdfc 500', 'received 400 from kumar', 'need 500 from kumar', 'need to pay 500 to ravi and 300 to kumar'])('not booked as owed: %s', (text) => {
    expect(owedLater(text)).toBeNull();
  });
  it('only a typed message is read this way, never the words on a photo or a bill', () => {
    expect(interpretCaption('need to pay 120 to ram traders')?.acct?.owed).toBeUndefined();
    expect(interpretCaption('need to pay 120 to ram traders', [], [], { typed: true })).toMatchObject({ party: 'Ram Traders', acct: { kind: 'journal', owed: P } });
  });
});
