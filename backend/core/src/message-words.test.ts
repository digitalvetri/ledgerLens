import { describe, expect, it } from 'vitest';
import { interpretCaption } from './caption';
import { plainWords } from './message-words';
import { parseTextEntry, textAutoApprove } from './text-entry';

describe('plainWords', () => {
  it.each([
    ['recieved', 'received'], ['recievd', 'received'], ['piad', 'paid'], ['payed', 'paid'], ['withdrawed', 'withdrew'], ['widraw', 'withdraw'], ['withdrwal', 'withdrawal'], ['purchse', 'purchase'], ['purchsed', 'purchased'], ['purchesed', 'purchased'], ['tranfered', 'transferred'], ['transferd', 'transferred'], ['depsoited', 'deposited'], ['expences', 'expenses'], ['comission', 'commission'], ['insurence', 'insurance'], ['intrest', 'interest'], ['maintainance', 'maintenance'], ['credted', 'credited'], ['petorl', 'petrol'], ['salry', 'salary'], ['trasnferred', 'transferred'], ['electrcity', 'electricity'], ['vadagai', 'rent'], ['கொடுத்தேன்', 'paid'],
  ])('%s → %s', (a, b) => expect(plainWords(a)).toBe(b));
  it.each(['repaid', 'precious', 'refined', 'kumar', 'rajan', 'ravi', 'prakash', 'brought', 'officer', 'commissioner', 'transformer', 'corrected', 'created', 'anand', 'saravanan', 'santosh', 'balaji', 'padi', 'balan', 'electrician', 'electricals', 'electronics', 'ravi travels', 'patrol', 'kovai traders', 'shanmugam', 'murugesan', 'selvam', 'deepa', 'vel agencies', 'customers'])('%s is left as it is', (a) => expect(plainWords(a)).toBe(a));
});

const acct = (t: string) => interpretCaption(t)?.acct;
describe('what a message means', () => {
  it.each([
    ['cash deposit paid 5000 for shop', 'payment'], ['Kumar deposited 8000 cash in our bank', 'payment'], ['paid outstanding 5000 to Ravi', 'payment'],
    ['sales commission 500 paid to Ravi', 'payment'], ['received 5000 from Arun for sales', 'receipt'],
  ])('%s is a %s, not a transfer, journal or invoice', (t, kind) => expect(acct(t)?.kind).toBe(kind));
  it('where a journey goes is not who was paid', () => {
    expect(interpretCaption('paid 2000 for travel expenses to Kovai')?.party).toBeNull();
    expect(interpretCaption('paid 2000 to Kovai')?.party).toBe('Kovai');
  });
  it('a payment still to be made is not booked', () => {
    for (const t of ['will pay 700 to Ravi', 'pay 500 to Ravi', 'need to pay 300 rent', '900 tomorrow to Ravi']) expect(textAutoApprove(parseTextEntry(t, new Date())), t).toBe(false);
    for (const t of ['paid 700 to Ravi', 'paid rent 900 for next month']) expect(textAutoApprove(parseTextEntry(t, new Date())), t).toBe(true);
  });
});

describe('misspelt messages of every voucher', () => {
  // [message, voucher, the words that are misspelt]
  const MESSAGES: [string, string, string[]][] = [
    ['Paid 10000 for salary to Suresh cash', 'payment', ['paid', 'salary', 'cash']],
    ['transferred 4000 to Kumar for transport', 'payment', ['transferred', 'transport']],
    ['Received 15000 from Kumar Traders', 'receipt', ['received']],
    ['withdrew 7100 cash from bank', 'contra', ['withdrew', 'cash']],
    ['deposited 8100 cash in bank', 'contra', ['deposited', 'cash']],
    ['transferred 2000 from savings account to current account', 'contra', ['transferred', 'savings', 'current', 'account']],
    ['Monthly depreciation 3100', 'journal', ['depreciation']],
    ['provision for audit fees 5100', 'journal', ['provision']],
    ['Sold goods 12000 to Arun Stores on credit', 'sale', ['sold', 'goods', 'credit']],
    ['credit sales 12000 to Arun Stores', 'sale', ['sales', 'credit']],
    ['Purchased materials 9000 from Vel Agencies on credit', 'purchase', ['purchased', 'materials', 'credit']],
    ['Sales return from Arun Stores 700', 'sale_return', ['sales', 'return']],
    ['credit note to Arun Stores 700', 'sale_return', ['credit', 'note']],
    ['Purchase return to Vel Agencies 600', 'purchase_return', ['purchase', 'return']],
    ['purchase return of 200 from ram traders', 'purchase_return', ['purchase', 'return']],
    ['debit note to Vel Agencies 600', 'purchase_return', ['debit', 'note']],
  ];
  /** Every way to swap two letters, leave one out, double one or hit a wrong vowel (the first letter is kept). */
  const slips = (w: string) => {
    const out = new Set<string>();
    for (let i = 1; i < w.length; i++) {
      out.add(w.slice(0, i) + w.slice(i + 1));
      out.add(w.slice(0, i) + w[i] + w.slice(i));
      if (i + 1 < w.length) out.add(w.slice(0, i) + w[i + 1] + w[i] + w.slice(i + 2));
      if (/[aeiou]/.test(w[i]!)) for (const v of 'aeiou') out.add(w.slice(0, i) + v + w.slice(i + 1));
    }
    out.delete(w);
    return [...out];
  };
  it.each(MESSAGES)('%s', (m, kind, keys) => {
    expect(acct(m)).toMatchObject({ kind, sure: true });
    const wrong: string[] = [], held: string[] = [];
    let n = 0;
    for (const k of keys) for (const x of slips(k)) {
      const t = m.replace(new RegExp(k, 'i'), x), a = acct(t), e = parseTextEntry(t, new Date());
      n++;
      if (a?.kind === kind && a.sure) continue;
      // Not understood: it must then be held, never booked as another voucher.
      (a?.sure || (e.flags.length === 0 && !a?.hold && textAutoApprove(e)) ? wrong : held).push(`${t} → ${a?.kind}`);
    }
    if (process.env.SHOW_SLIPS) console.log(`${m}: ${n - wrong.length - held.length}/${n}`, { wrong, held });
    expect(wrong).toEqual([]);
    expect(held.length / n).toBeLessThan(0.1);
  });
  it.each([
    ['purchase retuen of 200 from ram traders', 'purchase_return', 'Ram Traders'], ['sales rtuen of 300 from Arun Stores', 'sale_return', 'Arun Stores'], ['sels retrun 300 from Arun Stores', 'sale_return', 'Arun Stores'],
    ['purches retn 200 to Vel Agencies', 'purchase_return', 'Vel Agencies'], ['salesreturn 300 from Arun Stores', 'sale_return', 'Arun Stores'],
  ])('%s', (t, kind, party) => expect(interpretCaption(t)).toMatchObject({ acct: { kind, sure: true }, party }));
  it.each(['salem', 'saleh', 'same return', 'rent', 'retail', 'credit not paid', 'cash some 500', 'need to receive 500 from ravi', 'case deposit', 'some goods', 'noor', 'renuka', 'ratna', 'raman', 'capitol', 'sales rent', 'form', 'goods rate', 'rithan', 'materials ratan'])('%s is left as it is', (a) => expect(plainWords(a)).toBe(a));
});
