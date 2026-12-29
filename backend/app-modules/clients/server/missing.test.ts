/** "What is missing": bank lines sorted under the paper that would explain them (made-up names). */
import { describe, expect, it } from 'vitest';
import { askedIds, askText, missingBetween, whatIsMissing, type AskPart, type MissingInput, type MissingLine } from '../shared/missing';

let n = 0;
const line = (day: string, rupees: number, narration: string): MissingLine => ({ id: `l${++n}`, day, dir: rupees < 0 ? 'out' : 'in', paise: Math.abs(rupees) * 100, narration });
const NEFT = (payee: string, said: string) => `NEFT DR-SBIN0012345-${payee}-NETBANK, MUM-HDFCH00000000001-${said}`;
const CHQ = (who: string) => `CHQ DEP - CTS CLG1 - SERVICE BRANCH: ${who} :CANARA BANK`;
const bill = (kind: 'sale' | 'purchase', party: string, rupees: number, day = '2026-10-10') => ({ kind, party, paise: rupees * 100, day });
const run = (lines: MissingLine[], over: Partial<MissingInput> = {}) => whatIsMissing({ clientName: 'Lotus Interiors', lines, bills: [], settled: [], bankFrom: null, bankTo: null, ...over });

describe('suppliers and customers', () => {
  it('a supplier paid with no bill, and one whose bills are less than what was paid', () => {
    const m = run([line('2026-10-01', -5000, NEFT('MERIDIAN BOARDS LLP', 'BILL PAYMENT')), line('2026-10-05', -2000, NEFT('MERIDIAN BOARDS LL', 'BILL PAYMENT')), line('2026-10-06', -900, NEFT('CORAL PAINTS', 'BILL PAYMENT'))], { bills: [bill('purchase', 'Coral Paints', 1000)], settled: [{ party: 'Coral Paints', dir: 'out', paise: 60000 }] });
    expect(m.suppliers.map((s) => [s.party, s.moneyPaise, s.billPaise, s.shortPaise, s.lines.length])).toEqual([['MERIDIAN BOARDS LLP', 700000, 0, 700000, 2], ['Coral Paints', 150000, 100000, 50000, 1]]);
  });
  it('bills cover the money: only which bill is asked', () => {
    const m = run([line('2026-10-20', 400, CHQ('VELAN STORES'))], { bills: [bill('sale', 'Velan Stores', 300), bill('sale', 'Velan Stores', 200)] });
    expect(m.customers).toEqual([]);
    expect(m.which).toMatchObject([{ party: 'Velan Stores', dir: 'in', billPaise: 50000 }]);
  });
  it('a sale to a party is no purchase bill for money paid to it', () => {
    expect(run([line('2026-10-20', -400, NEFT('VELAN STORES', 'BILL PAYMENT'))], { bills: [bill('sale', 'Velan Stores', 900)] }).suppliers[0]).toMatchObject({ billPaise: 0, shortPaise: 40000 });
  });
});

describe('other lines', () => {
  it('expenses by their own words, also for a later line of that payee with no words; tax, cash and returned cheques apart', () => {
    const m = run([
      line('2026-09-04', -4500, NEFT('MOHAN R', 'GODOWN RENT')), line('2026-11-04', -4500, NEFT('MOHAN R', 'BB00N00000000001')),
      line('2026-10-07', -1000, NEFT('BRIGHT ADVISORS PRIVATE LIMITED', 'TDS')), line('2026-10-08', -1770, NEFT('BRIGHT ADVISORS PRIVATE LIMITED', 'AUDITOR FEES')),
      line('2026-10-20', 50000, 'CASH DEPOSIT BY - SELF - TOWN HALL'),
      line('2026-10-10', 1700, CHQ('VELAN STORES')), line('2026-10-10', -1700, 'CHQ DEP RET- FUNDS INSUFFICIENT'),
    ]);
    expect(m.expenses.map((e) => [e.party, e.head, e.paise])).toEqual([['BRIGHT ADVISORS PRIVATE LIMITED', 'Audit Fees', 177000], ['MOHAN R', 'Rent', 900000]]);
    expect([m.tax.length, m.cash.length, m.returned.length, m.customers.length, m.suppliers.length]).toEqual([1, 1, 2, 0, 0]);
  });
  it('a payment with no words is what the explained payments to that payee were for', () => {
    const m = run([line('2026-11-04', -4500, NEFT('MOHAN R', 'BB00N00000000001'))], { settled: [{ party: null, dir: 'out', paise: 450000, narration: NEFT('MOHAN R', 'GODOWN RENT') }] });
    expect(m.suppliers).toEqual([]);
    expect(m.expenses).toMatchObject([{ party: 'MOHAN R', head: 'Rent', paise: 450000 }]);
  });
  it('every line is in exactly one place', () => {
    const lines = [line('2026-10-01', -5000, NEFT('MERIDIAN BOARDS LLP', 'BILL PAYMENT')), line('2026-10-02', 10, '000123'), line('2026-10-03', 700, CHQ('VELAN STORES')), line('2026-10-04', -20, NEFT('SALIM E', 'TRANSPORT CHRGE'))];
    const m = run(lines);
    const seen = [...m.suppliers, ...m.customers, ...m.which, ...m.expenses].flatMap((x) => x.lines).concat(m.tax, m.cash, m.returned, m.unnamed).map((l) => l.id);
    expect(seen.sort()).toEqual(lines.map((l) => l.id).sort());
    expect(m).toMatchObject({ count: 4, inPaise: 71000, outPaise: 502000 });
  });
  it('months the statements cover with no bills', () => {
    const m = run([line('2026-09-02', 500, CHQ('VELAN STORES'))], { bills: [bill('sale', 'Velan Stores', 100, '2026-10-03')], bankFrom: '2026-09-01', bankTo: '2026-11-30' });
    expect(m.salesMonths).toEqual(['2026-09', '2026-11']);
    expect(m.purchaseMonths).toEqual([]);
  });
});

describe('the message', () => {
  const m = run([line('2026-10-01', -5000, NEFT('MERIDIAN BOARDS LLP', 'BILL PAYMENT')), line('2026-10-03', 700, CHQ('VELAN STORES'))]);
  it('asks only for what is ticked, with amount and date', () => {
    const only = new Set<AskPart>(['suppliers']);
    expect(askText(m, only)).toBe('Please send these so we can complete your accounts:\n\n1. Purchase bills for these payments:\n• MERIDIAN BOARDS LLP: ₹5,000 on 01 Oct');
    expect(askedIds(m, only)).toEqual(m.suppliers[0]!.lines.map((l) => l.id));
    expect(askText(m, new Set())).toBe('');
  });
});

describe('some days only', () => {
  it('keeps the lines and months of those days, both ends counted, and adds them up again', () => {
    const all = run([
      line('2026-09-30', -100, NEFT('MERIDIAN BOARDS LLP', 'BILL PAYMENT')), line('2026-10-01', -200, NEFT('MERIDIAN BOARDS LLP', 'BILL PAYMENT')),
      line('2026-10-31', 500, CHQ('VELAN STORES')), line('2026-11-01', 700, 'CASH DEPOSIT BY - SELF - TOWN'),
    ], { bankFrom: '2026-09-01', bankTo: '2026-11-30' });
    const oct = missingBetween(all, '2026-10-01', '2026-10-31');
    expect([oct.count, oct.inPaise, oct.outPaise]).toEqual([2, 50000, 20000]);
    expect(oct.suppliers.map((s) => s.lines.map((l) => l.day))).toEqual([['2026-10-01']]);
    expect(oct.cash).toEqual([]);
    expect([oct.salesMonths, oct.purchaseMonths]).toEqual([['2026-10'], ['2026-10']]);
    expect(missingBetween(all, '', '')).toEqual(all);
    expect(missingBetween(all, '2026-11-01', '')).toMatchObject({ count: 1, suppliers: [], customers: [] });
  });
});
