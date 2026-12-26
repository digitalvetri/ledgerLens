/**
 * The books as double entry (real Postgres + RLS; no AI; made-up names): bank lines settle the bills they pay, parties
 * sit on the side they belong, TDS clears only what was deducted, openings are told as they are, and nothing is forced.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { matchTransactions, type ReconLine, type ReconTxn } from '@ledgerlens/core';
import { and, bankAccounts, bankStatements, bankLines, clientDocuments, closeAppDb, deBankStatementLines, deCompanies, deLedgers, eq, isNull, sql, transactions, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { keys, putObject } from '@ledgerlens/server';
import { booksSync } from './processors/books-sync';
import { reconcile } from './processors/reconcile';
import { statementIntake } from './processors/statement-intake';

vi.mock('server-only', () => ({}));

/* eslint-disable @typescript-eslint/no-explicit-any -- app modules are loaded at run time */
const DE = '@ledgerlens/modules/data-entry/server';
let AB: any, R: any, CAT: any, GST: any, DB: any;
let firmId = '', ownerId = '', bank = '';
let g: Awaited<ReturnType<typeof makeGroup>>;
const P = (r: number) => Math.round(r * 100);

beforeAll(async () => {
  AB = await import(`${DE}/autoBooks`);
  R = (await import(`${DE}/services/BookkeepingReportService`)).BookkeepingReportService;
  CAT = (await import(`${DE}/services/BookkeepingBankCategorizeService`)).BookkeepingBankCategorizeService;
  GST = (await import(`${DE}/services/BookkeepingGstService`)).BookkeepingGstService;
  DB = await import(`${DE}/lib/prisma`);
});
afterAll(() => closeAppDb());
beforeEach(async () => {
  ({ firmId, ownerId } = await makeFirm());
  g = await makeGroup(firmId, { clientName: `Double ${randomUUID().slice(0, 6)}` });
  bank = await withFirm(firmId, async (tx) => (await tx.insert(bankAccounts).values({ firmId, clientId: g.clientId, kind: 'bank', bankName: 'HDFC Bank', accountMasked: 'XX4321', last4: '4321' }).returning())[0]!.id);
});

const at = (d: string) => new Date(`2026-${d}T06:30:00Z`);
const run = async () => { await reconcile(firmId, { clientId: g.clientId }); await booksSync(firmId, g.clientId); };
const person = () => ({ ...AB.session(firmId), userId: ownerId });
const company = async () => (await withFirm(firmId, (tx) => tx.select().from(deCompanies).where(and(eq(deCompanies.clientId, g.clientId), isNull(deCompanies.deletedAt)))))[0]!.id;
const inBooks = <T>(fn: (co: string) => Promise<T>): Promise<T> => company().then((co) => AB.inBooks(firmId, () => fn(co)));

/** An invoice with 18% GST in the given total. */
async function bill(kind: 'sale' | 'purchase', party: string, no: string, day: string, total: number, state = 'auto_approved') {
  const taxable = Math.round((P(total) / 1.18)), tax = P(total) - taxable, half = Math.floor(tax / 2);
  await withFirm(firmId, (tx) => tx.insert(transactions).values({
    firmId, clientId: g.clientId, clientGroupId: g.groupId, shortId: randomUUID().slice(0, 8).toUpperCase(), amountPaise: P(total), txnAt: at(day), direction: kind === 'sale' ? 'inflow' : 'outflow', provider: 'other', txnStatus: 'success',
    source: 'manual', reviewState: state, payMode: 'unknown', partyName: party, billNo: no, billKind: kind, narration: 'Cement', valueSources: { amount: 'printed', date: 'printed', tax: 'printed', party: 'printed' },
    billTax: { taxablePaise: taxable, cgstPaise: half, sgstPaise: tax - half, igstPaise: null },
  } as never));
}
async function statement(lines: [day: string, narration: string, rupees: number][], over: object = {}) {
  await withFirm(firmId, async (tx) => {
    const [s] = await tx.insert(bankStatements).values({ firmId, clientId: g.clientId, bankName: 'HDFC Bank', fileKey: `t/${randomUUID()}`, bankAccountId: bank, parseStatus: 'parsed', periodStart: at('09-01'), periodEnd: at('11-30'), ...over } as typeof bankStatements.$inferInsert).returning();
    for (const [day, narration, r] of lines) await tx.insert(bankLines).values({ firmId, statementId: s!.id, bankAccountId: bank, postedAt: at(day), narration, debitPaise: r < 0 ? P(-r) : 0, creditPaise: r > 0 ? P(r) : 0, lineHash: randomUUID() });
  });
  await run();
}
const challan = (month: string, rupees: number) => withFirm(firmId, (tx) => tx.insert(clientDocuments).values({
  id: randomUUID(), firmId, clientId: g.clientId, fileName: 'challan.pdf', mime: 'application/pdf', bytes: 1, fileKey: `t/${randomUUID()}`, status: 'sorted', docType: 'tax_challan', result: { note: '', filed: 'matched', rentTds: { month, paise: P(rupees) } },
} as never));
/** Active vouchers as "type: Dr X 10, Cr Y 10"; each must balance. */
const vouchers = () => inBooks(async (co) => {
  const vs = await DB.prisma.bookkeepingVoucher.findMany({ where: { tallyCompanyId: co, status: 'active', deletedAt: null }, select: { voucherTypeCode: true, date: true, entries: { select: { entryType: true, amountPaise: true, ledger: { select: { name: true } } } } } });
  return vs.map((v: any) => {
    const sum = (s: string) => v.entries.filter((e: any) => e.entryType === s).reduce((n: number, e: any) => n + Number(e.amountPaise), 0);
    expect(sum('dr')).toBe(sum('cr'));
    return `${v.voucherTypeCode}: ${v.entries.map((e: any) => `${e.entryType === 'dr' ? 'Dr' : 'Cr'} ${e.ledger.name} ${Number(e.amountPaise) / 100}`).sort().reverse().join(', ')}`;
  }).sort() as string[];
});
const money = async () => (await vouchers()).filter((v) => /^(payment|receipt|journal)/.test(v));
/** Closing balances in rupees, debit positive, with the group. */
const balances = () => inBooks(async (co) => {
  const tb = await R.trialBalance(AB.session(firmId), co, {});
  return Object.fromEntries(tb.rows.filter((r: any) => r.closingPaise).map((r: any) => [r.ledgerName, [r.groupName, r.closingPaise / 100]])) as Record<string, [string, number]>;
});
const sheet = () => inBooks(async (co) => {
  const bs = await R.balanceSheet(AB.session(firmId), co, { asOf: '2027-03-31' });
  const of = (l: any[]) => Object.fromEntries(l.map((x) => [x.groupName, x.amountPaise / 100]));
  return { assets: of(bs.assets.groups), liabilities: of(bs.liabilities.groups), difference: bs.differencePaise / 100 };
});
const openBills = (side: 'receivable' | 'payable') => inBooks(async (co) => (await R.outstandings(AB.session(firmId), co, { side, asOf: '2027-03-31' })).parties.map((p: any) => [p.ledger_name, p.total_paise / 100, p.bills.map((b: any) => [b.bill_ref, b.pending_paise / 100])]));
const bankLedger = async () => { const co = await company(); return (await withFirm(firmId, (tx) => tx.select({ id: deLedgers.id }).from(deLedgers).where(and(eq(deLedgers.tallyCompanyId, co), sql`${deLedgers.name} like '%4321%'`))))[0]!.id; };
const suggest = async () => { const b = await bankLedger(); return inBooks(async (co) => (await CAT.proposeForLedger(person(), co, b)).proposals) as Promise<any[]>; };
const confirm = async (p: any, over: object = {}) => { const b = await bankLedger(); const r: any = await inBooks((co) => CAT.commitProposals(person(), co, b, [{ lineId: p.lineId, counterLedgerId: p.counterLedgerId, voucherType: p.voucherType, ...over }])); expect(r).toMatchObject({ posted: 1, errorCount: 0 }); };
const NEFT = (payee: string, said: string) => `NEFT DR-SBIN0012345-${payee}-NETBANK, MUM-HDFCH00000000001-${said}`;

describe('settling invoices', () => {
  it('1: a supplier bill and the bank payment of the same amount, though paid two days before the bill date', async () => {
    await bill('purchase', 'Meridian Boards LLP', 'MB/1', '11-19', 118_000);
    await statement([['11-17', '50200000000001-TPT-HDFCB62CA762E158-MERIDIAN BOARDS LLP', -118_000]]);
    expect(await money()).toEqual(['payment: Dr Meridian Boards LLP 118000, Cr HDFC Bank XX4321 118000']);
    expect((await balances())['Meridian Boards LLP']).toBeUndefined();
    expect(await openBills('payable')).toEqual([]);
  });

  it('1b: paid before the bill only when it is the one bill it can be', () => {
    const t = (id: string, day: string, over: Partial<ReconTxn> = {}): ReconTxn => ({ id, utr: null, amountPaise: 500_00, txnAt: at(day), direction: 'outflow', partyName: 'Meridian Boards LLP', invoice: true, ...over });
    const l = (id: string, day: string): ReconLine => ({ id, extractedUtr: null, refNo: null, postedAt: at(day), debitPaise: 500_00, creditPaise: 0, narration: 'NEFT DR-MERIDIAN BOARDS LLP' });
    const pairs = (a: ReconTxn[], b: ReconLine[]) => matchTransactions(a, b).matches.map((m) => [m.transactionId, m.bankLineId]);
    expect(pairs([t('a', '11-14')], [l('x', '11-10')])).toEqual([['a', 'x']]);
    expect(pairs([t('a', '11-14'), t('b', '11-15')], [l('x', '11-10')])).toEqual([]); // two bills it could be
    expect(pairs([t('a', '11-14')], [l('x', '11-10'), l('y', '11-09')])).toEqual([]); // two payments it could be
    expect(pairs([t('a', '11-25')], [l('x', '11-10')])).toEqual([]); // too long before
    expect(pairs([t('a', '11-14', { direction: 'inflow' })], [l('x', '11-10')])).toEqual([]); // the money went the other way
    expect(pairs([t('a', '11-14', { direction: 'inflow' })], [{ ...l('x', '11-10'), debitPaise: 0, creditPaise: 500_00 }])).toEqual([]); // a customer's money may be for older dues
    expect(pairs([t('a', '11-14', { partyName: 'Harbour Boards LLP' })], [l('x', '11-10')])).toEqual([]);
  });

  it('2: one receipt of exactly what a customer owes on two invoices settles both', async () => {
    await bill('sale', 'Lotus Interiors', 'S/1', '10-06', 1_266);
    await bill('sale', 'Lotus Interiors', 'S/2', '10-07', 1_266);
    await bill('sale', 'Lotus Interiors', 'S/3', '11-02', 5_900); // later: not paid by it
    await statement([['10-22', 'NEFT CR-UTIB0001234-LOTUS INTERIORS-OUR SHOP-AXSK000000000001', 2_532]]);
    expect(await money()).toEqual(['receipt: Dr HDFC Bank XX4321 2532, Cr Lotus Interiors 2532']);
    expect(await openBills('receivable')).toEqual([['Lotus Interiors', 5_900, [['S/3', 5_900]]]]);
  });

  it('2b: nothing is settled while anything about the party is in doubt', async () => {
    await bill('sale', 'Lotus Interiors', 'S/1', '10-06', 1_000);
    await bill('sale', 'Lotus Interiors', 'S/2', '10-07', 1_000);
    await bill('sale', 'Lotus Interiors', 'S/9', '10-08', 700, 'needs_review'); // a bill still to be checked
    await bill('sale', 'Cedar Homes', 'C/1', '10-06', 900);
    await bill('sale', 'Cedar Homes', 'C/2', '10-07', 900);
    await statement([
      ['10-22', 'NEFT CR-UTIB0001234-LOTUS INTERIORS-OUR SHOP-AXSK000000000001', 2_000],
      ['10-10', 'NEFT CR-UTIB0001234-CEDAR HOMES-OUR SHOP-AXSK000000000007', 300], // earlier money of theirs, not explained
      ['10-23', 'NEFT CR-UTIB0001234-CEDAR HOMES-OUR SHOP-AXSK000000000008', 1_800],
    ]);
    expect(await money()).toEqual([]);
  });

  it('3: a part payment to a supplier waits; confirmed, it lowers what is owed and the rest stays', async () => {
    await bill('purchase', 'Meridian Boards LLP', 'MB/1', '10-05', 11_800);
    await statement([['10-20', NEFT('MERIDIAN BOARDS LLP', 'BILL PAYMENT'), -5_000]]);
    expect(await money()).toEqual([]);
    const [p] = await suggest();
    expect(p).toMatchObject({ counterLedgerName: 'Meridian Boards LLP', voucherType: 'payment' });
    await confirm(p); await run();
    expect(await money()).toEqual(['payment: Dr Meridian Boards LLP 5000, Cr HDFC Bank XX4321 5000']);
    expect((await balances())['Meridian Boards LLP']).toEqual(['Sundry Creditors', -6_800]);
  });

  it('4: a part receipt from a customer waits; confirmed, the rest stays owed', async () => {
    await bill('sale', 'Lotus Interiors', 'S/1', '10-05', 11_800);
    await statement([['10-20', 'NEFT CR-UTIB0001234-LOTUS INTERIORS-OUR SHOP-AXSK000000000001', 4_000]]);
    expect(await money()).toEqual([]);
    const [p] = await suggest();
    expect(p).toMatchObject({ counterLedgerName: 'Lotus Interiors', voucherType: 'receipt' });
    await confirm(p); await run();
    expect((await balances())['Lotus Interiors']).toEqual(['Sundry Debtors', 7_800]);
  });

  it('14: the same statement uploaded twice: one payment, one voucher', async () => {
    await bill('purchase', 'Meridian Boards LLP', 'MB/1', '10-05', 11_800);
    const csv = 'Date,Narration,Chq/Ref Number,Withdrawal Amt,Deposit Amt,Closing Balance\n20/10/2026,NEFT DR-SBIN0012345-MERIDIAN BOARDS LLP-BILL PAYMENT,N1,11800.00,,38200.00\n21/10/2026,UPI-UNKNOWN SHOP,630000000003,100.00,,38100.00\n';
    for (const name of ['a.csv', 'b.csv']) {
      const id = randomUUID(), fileKey = keys.statement(firmId, id, name);
      await putObject(fileKey, Buffer.from(csv), 'text/csv');
      await withFirm(firmId, (tx) => tx.insert(bankStatements).values({ id, firmId, clientId: g.clientId, bankAccountId: bank, bankName: 'HDFC Bank', fileKey, fileName: name, source: 'upload', parseStatus: 'queued', uploadedBy: 'test' }));
      expect(await statementIntake(firmId, id)).toMatchObject({ status: 'parsed', inserted: name === 'a.csv' ? 2 : 0 });
      await run();
      expect(await money()).toEqual(['payment: Dr Meridian Boards LLP 11800, Cr HDFC Bank XX4321 11800']);
    }
  });

  it('15: settling an invoice posts no second purchase or sale, however often the matching runs', async () => {
    await bill('purchase', 'Meridian Boards LLP', 'MB/1', '10-05', 11_800);
    await bill('sale', 'Lotus Interiors', 'S/1', '10-06', 2_360);
    await statement([['10-20', NEFT('MERIDIAN BOARDS LLP', 'BILL PAYMENT'), -11_800], ['10-21', 'NEFT CR-UTIB0001234-LOTUS INTERIORS-OUR SHOP-AXSK000000000001', 2_360]]);
    const first = await vouchers();
    expect(first.map((v) => v.split(':')[0])).toEqual(['payment', 'purchase', 'receipt', 'sales']);
    await run(); await run();
    expect(await vouchers()).toEqual(first);
    expect([await openBills('payable'), await openBills('receivable')]).toEqual([[], []]);
  });
});

describe('which side a party is on', () => {
  it('8: a customer opened by a purchase bill is a debtor when it owes the client', async () => {
    await bill('purchase', 'Coral Tiles', 'P/1', '10-01', 1_180); await run();
    expect((await balances())['Coral Tiles']).toEqual(['Sundry Creditors', -1_180]);
    await bill('sale', 'Coral Tiles', 'S/1', '10-10', 5_900); await run();
    expect((await balances())['Coral Tiles']).toEqual(['Sundry Debtors', 4_720]);
    expect((await sheet()).assets).toMatchObject({ 'Sundry Debtors': 4_720 });
    const v = await vouchers(); await run(); expect(await vouchers()).toEqual(v); // only the group moved
  });

  it('9: a supplier opened by a sale is a creditor when it is owed; money paid ahead stays with its own kind', async () => {
    await bill('sale', 'Coral Tiles', 'S/1', '10-01', 1_180); await run();
    await bill('purchase', 'Coral Tiles', 'P/1', '10-10', 5_900);
    await bill('purchase', 'Meridian Boards LLP', 'MB/1', '10-05', 1_180);
    await statement([['10-20', NEFT('MERIDIAN BOARDS LLP', 'BILL PAYMENT'), -5_000]]);
    await confirm((await suggest())[0]); await run();
    const b = await balances();
    expect(b['Coral Tiles']).toEqual(['Sundry Creditors', -4_720]);
    expect(b['Meridian Boards LLP']).toEqual(['Sundry Creditors', 3_820]); // only ever a supplier
    expect((await sheet()).difference).toBe(0);
  });
});

describe('TDS', () => {
  it('10: rent paid less TDS, proved by the challan: gross rent, net from the bank, TDS owed', async () => {
    await challan('2026-09', 1_000);
    await statement([['09-04', NEFT('VELAN K', 'GODOWN RENT'), -4_500], ['09-04', NEFT('MOHAN R', 'GODOWN RENT'), -4_500], ['11-04', NEFT('VELAN K', 'GODOWN RENT'), -4_500]]);
    const b = await balances();
    expect(b['Godown Rent']).toEqual(['Indirect Expenses', 10_000]);
    expect(b['TDS Payable']![1]).toBe(-1_000);
    expect(b['HDFC Bank XX4321']![1]).toBe(-9_000); // November has no challan: it waits
    await run();
    expect(await balances()).toEqual(b);
  });

  it('10b: a challan that does not fit the rent explains nothing', async () => {
    await challan('2026-09', 990);
    await statement([['09-04', NEFT('VELAN K', 'GODOWN RENT'), -4_500]]);
    expect(await money()).toEqual([]);
  });

});

it('16: GST, profit, balance sheet, parties and bank agree with each other; waiting lines change none of them', async () => {
  await withFirm(firmId, (tx) => tx.execute(sql`update clients set gst_registration = 'registered' where id = ${g.clientId}`));
  await bill('sale', 'Lotus Interiors', 'S/1', '10-05', 11_800);
  await bill('sale', 'Cedar Homes', 'C/1', '10-06', 2_360);
  await bill('purchase', 'Meridian Boards LLP', 'MB/1', '10-07', 5_900);
  await run();
  const s = AB.session(firmId);
  const all = () => inBooks(async (co) => {
    const r = await GST.gstr3b(s, co, '2026-10-01', '2026-10-31');
    const pl = await R.profitAndLoss(s, co, {}), tb = await R.trialBalance(s, co, {}), bs = await R.balanceSheet(s, co, { asOf: '2027-03-31' });
    return { r, profit: pl.netProfitPaise, dr: tb.totals.closingDebitPaise, cr: tb.totals.closingCreditPaise, bs: bs.differencePaise };
  });
  const before: any = await all();
  expect(before.dr).toBe(before.cr);
  expect(before.bs).toBe(0);
  const b = await balances();
  expect([b['Output CGST']![1], b['Output SGST']![1], b['Sales']![1], b['Lotus Interiors']![1], b['Cedar Homes']![1], b['Meridian Boards LLP']![1]]).toEqual([-1_080, -1_080, -12_000, 11_800, 2_360, -5_900]);
  expect(JSON.stringify(before.r)).toContain(String(P(1_080)));
  await statement([['10-20', 'UPI/DR/UNKNOWN SHOP', -333], ['10-21', 'NEFT CR/UNKNOWN PAYER', 4_500], ['10-22', NEFT('BABU S', 'TRANSPORT CHARGES'), -300]]);
  expect(await all()).toEqual(before);
  const co = await company();
  expect(await withFirm(firmId, (tx) => tx.select().from(deBankStatementLines).where(eq(deBankStatementLines.tallyCompanyId, co)))).toHaveLength(3); // seen in bank reconciliation
});
