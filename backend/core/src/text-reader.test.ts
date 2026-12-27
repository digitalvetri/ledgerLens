import { describe, expect, it } from 'vitest';
import { sentenceOf, type TextFacts } from './text-reader';

const f = (o: Partial<TextFacts>): TextFacts => ({ status: 'happened', action: 'paid_person', person: '', amount: 0, mode: 'not_said', bank: '', on_credit: false, advance: false, what: '', cost: 'other', day: 'not_said', ...o });
describe('the AI reading of a typed message', () => {
  it('is written as a plain sentence', () => {
    expect(sentenceOf(f({ person: 'Ravi', amount: 5000, mode: 'gpay' }), 'Ravikku 5k gpay panniten')).toEqual({ say: 'paid 5000 to ravi by gpay' });
    expect(sentenceOf(f({ action: 'bought_goods', person: 'Vel Traders', amount: 900, on_credit: true }), 'Vel Traders kitta saaman 900 kadan')).toEqual({ say: 'purchased goods 900 from vel traders on credit' });
  });
  it('waits when unsure, or when the amount or name is not in the message', () => {
    expect(sentenceOf(f({ status: 'unclear', person: 'Latha', amount: 600 }), 'Latha 600 gpay')).toEqual({ hold: true });
    expect(sentenceOf(f({ person: 'Ravi', amount: 50000 }), 'Ravi ku 5000 kuduthen')).toEqual({ hold: true });
    expect(sentenceOf(f({ person: 'Kumar', amount: 5000 }), 'Ravi ku 5000 kuduthen')).toEqual({ hold: true });
  });
});
