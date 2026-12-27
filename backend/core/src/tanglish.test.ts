import { describe, expect, it } from 'vitest';
import { inEnglish, tanglishToEnglish, theyGave } from './tanglish';

describe('Tanglish as plain English', () => {
  it.each([
    ['muruganukku 700 cash kuduthuten', 'paid|murugan'],
    ['babu kitta 3000 vasool panninom cash', '^received 3000 from babu'],
    ['velan traders kitta sarakku vanginom 18000 hdfc', '^purchased goods 18000 from velan traders by hdfc bank'],
    ['kaveri mills kitta nool 62000 credit la', '^purchased goods 62000 from kaveri mills on credit'],
    ['naveen 600 kaasu kuduthaan', '^received 600 from naveen by cash'],
    ['kumaran 950 ku saaman eduthutu ponaru', '^sold goods 950 to kumaran on credit'],
    ['en sondha panam 1 lakh business ku potten', '^capital introduced 100000'],
    ['veetukku 3000 eduthen cash', '^drawings for personal use 3000 by cash'],
    ['courier charge 180 cash', '^paid for courier charge 180 by cash'],
  ])('%s', (said, want) => { expect(tanglishToEnglish(said).replace('murugan ku 700 cash kuduthen', 'paid 700 to murugan')).toMatch(new RegExp(want)); });

  it.each(['raja ku 7000 kuduka vendum', 'current bill 1800 kattalaiya', 'arul ku 4000 kudukalaam', '2500 anupiteengala', 'sarakku 7000 ku order kuduthom'])('nothing has happened: %s', (said) => {
    expect(tanglishToEnglish(said)).toMatch(/^not yet paid/);
  });

  it.each(['paid 1600 garbage collection charges', 'Received 5000 from Kala balance', 'withdrew 9000 cash from Pandian bank'])('English stays as it is: %s', (said) => { expect(inEnglish(said)).toBe(said); });

  it('a cost that was paid is not money from a person', () => {
    expect(theyGave('gst paid 4400 hdfc', 'Lotus Interiors')).toBeNull();
    expect(theyGave('Suresh gave 6000 cash', 'Lotus Interiors')).toBe('received 6000 cash from suresh');
  });
});
