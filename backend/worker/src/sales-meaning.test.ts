/* eslint-disable @typescript-eslint/no-explicit-any */
/** Sales: goods, services, credit, cash, advances, returns, discounts and orders, and what each does to every report (real Postgres; mock readers). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { MockExtractor, writeMockPng } from '@ledgerlens/core';
import { goodRaw } from '@ledgerlens/core/testutil';
import { and, bankAccounts, captures, closeAppDb, deCapturePostings, deCompanies, deLedgers, deVoucherEntries, deVouchers, entryProofs, eq, transactions, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { ingestMedia } from './processors/ingest';
import { processExtract } from './processors/extract';
import { parseTextCapture } from './processors/parse-text';
import { booksSync } from './processors/books-sync';

const CLIENT = 'Sowndarya Vadavalli CVS';
const MSG_TS = new Date('2026-10-12T06:30:00Z');
const deps = { primary: new MockExtractor({ modelName: 'claude-haiku-5-5' }), fallback: new MockExtractor({ modelName: 'claude-sonnet-5-5' }) };
const HDFC = 'HDFC Bank XX4321';

const DE = '@ledgerlens/modules/data-entry/server';
let AB: any, R: any, BUNDLE: any, DB: any;
let firmId = '';
let g: Awaited<ReturnType<typeof makeGroup>>;
async function newClient(name = CLIENT) {
  g = await makeGroup(firmId, { clientName: name });
  await withFirm(firmId, (tx) => tx.insert(bankAccounts).values({ firmId, clientId: g.clientId, kind: 'bank', bankName: 'HDFC Bank', accountMasked: 'XX4321', last4: '4321' }));
}
beforeAll(async () => {
  ({ firmId } = await makeFirm());
  AB = await import(`${DE}/autoBooks`);
  R = (await import(`${DE}/services/BookkeepingReportService`)).BookkeepingReportService;
  BUNDLE = await import(`${DE}/services/clientDashboardBundle`);
  DB = await import(`${DE}/lib/prisma`);
});
afterAll(() => closeAppDb());

let seed = 5000;
let utr = 628800000000;
const shot = (amount: string, payee: string | null, over: Parameters<typeof goodRaw>[0] = {}) =>
  writeMockPng(goodRaw({
    amount, utr: String(++utr), txn_datetime: '10 Oct 2026, 10:41 am', remarks: null,
    payer: { name: CLIENT, vpa: 'cvs@okhdfc', account_masked: 'XXXX4321', bank: 'HDFC Bank' },
    payee: { name: payee, vpa: null, account_masked: null, bank: 'Axis Bank' },
    ...over,
  }), { seed: seed++ });

async function sendImage(file: Buffer, caption: string | null, over: Partial<typeof captures.$inferInsert> = {}) {
  const [c] = await withFirm(firmId, (tx) => tx.insert(captures).values({
    firmId, clientId: g.clientId, clientGroupId: g.groupId, waMessageId: `WV${randomUUID().slice(0, 12)}`, senderName: 'Owner', messageTs: MSG_TS,
    rawMessage: { key: { id: 'x' } }, status: 'received', caption, kind: 'image', mime: 'image/png', ...over,
  }).returning());
  await ingestMedia(firmId, c!.id, { download: async () => ({ base64: file.toString('base64'), mimetype: 'image/png' }) });
  return { c: c!, out: await processExtract(firmId, c!.id, deps) };
}
const entryOf = async (captureId: string) => (await withFirm(firmId, (tx) => tx.select({ t: transactions }).from(entryProofs).innerJoin(transactions, eq(transactions.id, entryProofs.transactionId)).where(eq(entryProofs.captureId, captureId))))[0]?.t;
const sync = () => booksSync(firmId, g.clientId);

/** The posted, active voucher of an entry: "Payment | Cr HDFC Bank 100.00 | Dr Rent 100.00". */
async function voucher(transactionId: string): Promise<string | null> {
  return withFirm(firmId, async (tx) => {
    const [p] = await tx.select().from(deCapturePostings).where(eq(deCapturePostings.transactionId, transactionId));
    if (!p?.voucherId || p.status !== 'posted') return null;
    const [v] = await tx.select().from(deVouchers).where(eq(deVouchers.id, p.voucherId));
    if (v?.status !== 'active') return null;
    const ls = await tx.select({ n: deLedgers.name, t: deVoucherEntries.entryType, a: deVoucherEntries.amountPaise }).from(deVoucherEntries).innerJoin(deLedgers, eq(deLedgers.id, deVoucherEntries.ledgerId)).where(eq(deVoucherEntries.voucherId, v.id));
    const sum = (t: string) => ls.filter((l) => l.t === t).reduce((n, l) => n + Number(l.a), 0);
    expect(sum('dr')).toBe(sum('cr')); // every voucher balances
    return [v.voucherTypeCode, ...ls.map((l) => `${l.t === 'dr' ? 'Dr' : 'Cr'} ${l.n} ${Number(l.a) / 100}`).sort()].join(' | ');
  });
}




let n = 0;
const fresh = () => newClient(`Vetri Traders ${++n}`);
const on = (day: number) => `${String(day).padStart(2, '0')} Oct 2026, 10:41 am`;
/** Money received: the photo from the client's side. */
const got = (caption: string, amount: number, who: string, day = 6, over: object = {}) => buy(caption, amount, day, { screenshot_perspective: 'receiver', payer: { name: who, vpa: null, account_masked: null, bank: 'Axis Bank' }, payee: { name: null, vpa: null, account_masked: 'XXXX4321', bank: 'HDFC Bank' }, ...over });
/** A payment photo with its caption: the voucher it made (null = waiting). */
async function buy(caption: string, amount: number, day = 5, over: object = {}) {
  const { c } = await sendImage(await shot(String(amount), 'Kovai Mart', { txn_datetime: on(day), ...over } as never), caption); await sync();
  const t = (await entryOf(c.id))!; return { t, v: await voucher(t.id) };
}
async function say(body: string, day: number) {
  const ts = new Date(`2026-10-${String(day).padStart(2, '0')}T06:30:00Z`);
  const [c] = await withFirm(firmId, (tx) => tx.insert(captures).values({ firmId, clientId: g.clientId, clientGroupId: g.groupId, waMessageId: `WM${randomUUID().slice(0, 12)}`, messageTs: ts, kind: 'text', textBody: body, status: 'queued' }).returning());
  await parseTextCapture(firmId, c!.id); await sync();
  const t = await entryOf(c!.id); return t ? voucher(t.id) : null;
}
const P = (r: number) => Math.round(r * 100);
async function saleBill(seller: string, caption: string, taxable: number, tax: number, no: string, day = 5) {
  const [c] = await withFirm(firmId, (tx) => tx.insert(captures).values({ firmId, clientId: g.clientId, clientGroupId: g.groupId, waMessageId: `PP${randomUUID().slice(0, 12)}`, messageTs: MSG_TS, kind: 'image', caption, status: 'extracted' } as never).returning());
  const [t] = await withFirm(firmId, (tx) => tx.insert(transactions).values({
    firmId, clientId: g.clientId, clientGroupId: g.groupId, captureId: c!.id, shortId: randomUUID().slice(0, 8).toUpperCase(), amountPaise: P(taxable + tax), txnAt: new Date(`2026-10-${String(day).padStart(2, '0')}T06:30:00Z`), direction: 'inflow', provider: 'other', txnStatus: 'success',
    source: 'bill', reviewState: 'auto_approved', payMode: 'unknown', partyName: seller, billNo: no, billKind: 'sale', narration: caption, extractionRaw: { caption: { purpose: caption, caption } },
    billTax: { partyGstin: '33AAHFC1187L1ZD', taxablePaise: P(taxable), cgstPaise: P(tax / 2), sgstPaise: P(tax / 2), igstPaise: null }, valueSources: { amount: 'printed', date: 'printed', tax: 'printed', party: 'printed' },
  } as never).returning());
  await sync(); return voucher(t!.id);
}
/** Every report at once, in rupees; the trial balance and the balance sheet must agree each time. */
async function books(from = '2026-04-01', to = '2027-03-31') {
  const [co] = await withFirm(firmId, (tx) => tx.select().from(deCompanies).where(and(eq(deCompanies.clientId, g.clientId))));
  const s = AB.session(firmId);
  return AB.inBooks(firmId, async () => {
    const tb = await R.trialBalance(s, co!.id, {}), pl = await R.profitAndLoss(s, co!.id, { from, to }), bs = await R.balanceSheet(s, co!.id, { asOf: to });
    expect(tb.totals.closingDebitPaise).toBe(tb.totals.closingCreditPaise);
    expect(bs.differencePaise).toBe(0);
    const b = await BUNDLE.buildClientDashboardBundle(DB.prisma, { companyId: co!.id, from: '2026-04-01', to: '2027-03-31', preparedBy: 'x', firmContact: null });
    expect(b.stock.ends.at(-1)).toBe((await R.balanceSheet(s, co!.id, { asOf: '2027-03-31' })).assets.groups.flatMap((x: any) => x.ledgers).find((l: any) => l.ledgerName === 'Closing Stock')?.amountPaise ?? 0);
    const cost = (re: RegExp) => pl.expenses.rows.filter((r: any) => re.test(r.ledgerName)).reduce((t: number, r: any) => t + r.amountPaise, 0) / 100;
    const direct = tb.rows.filter((r: any) => ['Purchase Accounts', 'Direct Expenses'].includes(r.primaryGroupName)).map((r: any) => r.ledgerId);
    const cogs = (pl.openingStockPaise - pl.closingStockPaise + pl.expenses.rows.filter((r: any) => direct.includes(r.ledgerId)).reduce((t: number, r: any) => t + r.amountPaise, 0)) / 100;
    return { liab: bs.liabilities.groups.find((x: any) => x.groupName === 'Advances from customers')?.amountPaise / 100 || 0, stock: pl.closingStockPaise / 100, open: pl.openingStockPaise / 100, cogs, gross: pl.grossProfitPaise / 100, net: pl.netProfitPaise / 100, cost,
      asset: (name: string) => (bs.assets.groups.find((x: any) => x.groupName === 'Fixed Assets')?.ledgers.find((l: any) => l.ledgerName === name)?.amountPaise ?? 0) / 100,
      bal: (name: string) => (tb.rows.find((r: any) => r.ledgerName === name)?.closingPaise ?? 0) / 100 };
  }) as Promise<any>;
}


describe('what a sales message means', () => {
  it.each([
    ['Sold 10 chairs to ABC Traders 5000', 'sales | Cr Sales 5000 | Dr Abc Traders 5000'],
    ['Sold materials worth ₹15,000 to Kumar', 'sales | Cr Sales 15000 | Dr Kumar 15000'],
    ['Provided software services to ABC Company 20000', 'sales | Cr Service Sales 20000 | Dr Abc Company 20000'],
    ['Completed website development for Ravi Stores 30000', 'sales | Cr Service Sales 30000 | Dr Ravi Stores 30000'],
    ['Issued invoice for completed service to Bala 6000', 'sales | Cr Service Sales 6000 | Dr Bala 6000'],
    ['Sold goods on credit to Mani 4000', 'sales | Cr Sales 4000 | Dr Mani 4000'],
    ['Sold goods and received cash immediately 700', 'sales | Cr Sales 700 | Dr Cash 700'],
    ['Sold goods to Arul and received cash 900', 'sales | Cr Sales 900 | Dr Cash 900'],
    ['Received advance from Kannan for future order 1000', 'receipt | Cr Kannan 1000 | Dr Bank (not known yet) 1000'],
    ['Kumar returned goods 300', 'credit_note | Cr Kumar 300 | Dr Sales 300'],
    ['Gave post-sale discount to Kumar 200', 'journal | Cr Kumar 200 | Dr Discount Allowed 200'],
    ['Received quotation request from Devi 7000', null], ['Received order from Devi 8000', null], ['Order received from Devi but not delivered 8100', null], ['Quotation sent to Devi 7100', null],
    ['Completed website development for customer 30000', null], ['Customer returned goods 300', null],
  ] as const)('%s', async (body, want) => {
    await fresh();
    expect((await say(body, 6))?.replace('Sales Returns', 'Sales') ?? null).toBe(want);
  }, 30_000);
  it.each([['bike service done 500'], ['Paid for software services 900'], ['computer repair done for office 700']])('the client\'s own cost is never a sale: %s', async (body) => {
    await fresh(); expect((await say(body, 6)) ?? '').not.toContain('Sales');
  });
  it('on a payment photo: goods and services sold, straight to the bank', async () => {
    await fresh();
    expect((await got('Sold 10 chairs to ABC Traders', 5000, 'ABC Traders')).v).toBe(`sales | Cr Sales 5000 | Dr ${HDFC} 5000`);
    expect((await got('software services', 900, 'Bala Tech')).v).toBe(`sales | Cr Service Sales 900 | Dr ${HDFC} 900`);
    const b = await books(); expect(b).toMatchObject({ net: 5900, cogs: 0 });
  });
});

describe('sales in the reports', () => {
  it('a service sold uses up no stock; goods sold do', async () => {
    await fresh(); await buy('goods for resale', 500);
    await say('Provided consulting service to Mani 2000', 6);
    expect(await books()).toMatchObject({ stock: 500, cogs: 0, net: 2000 });
    await say('Sold goods on credit to Mani 800', 7);
    const b = await books(); expect(b).toMatchObject({ stock: 0, cogs: 500, net: 2300 }); expect(b.bal('Mani')).toBe(2800);
  });
  it('invoice with GST, then its payment: one sale, the customer settled', async () => {
    await fresh();
    expect(await saleBill('Kumar', 'goods sold', 1000, 180, 'INV/1')).toBe('sales | Cr Output CGST 90 | Cr Output SGST 90 | Cr Sales 1000 | Dr Kumar 1180');
    expect((await got('Sold materials to Kumar', 1180, 'Kumar', 9)).v).toBe(`receipt | Cr Kumar 1180 | Dr ${HDFC} 1180`);
    const b = await books(); expect(b.net).toBe(1000); expect([b.bal('Kumar'), b.bal('Output CGST')]).toEqual([0, -90]);
  });
  it('an advance is a liability until the invoice comes, which then uses it', async () => {
    await fresh();
    await got('Received advance for future order', 1000, 'Kannan');
    let b = await books(); expect(b).toMatchObject({ liab: 1000, net: 0 });
    await saleBill('Kannan', 'goods sold', 1500, 0, 'INV/2', 10);
    b = await books(); expect(b).toMatchObject({ liab: 0, net: 1500 }); expect(b.bal('Kannan')).toBe(500);
  });
  it('goods sent back undo the sale and are in stock again; a discount lowers what is owed', async () => {
    await fresh(); await buy('goods for resale', 1000);
    await say('Sold goods on credit to Mani 400', 6);
    expect(await books()).toMatchObject({ stock: 600, cogs: 400 });
    await say('Mani returned goods 100', 8);
    let b = await books(); expect(b).toMatchObject({ stock: 700, cogs: 300, net: 0 }); expect(b.bal('Mani')).toBe(300);
    await say('Discount given to Mani 50', 9);
    b = await books(); expect(b.net).toBe(-50); expect(b.bal('Mani')).toBe(250);
  });
  it('the same payment photo twice is one sale', async () => {
    await fresh();
    const { t } = await got('Sold goods', 650, 'Uma'); await got('Sold goods', 650, 'Uma', 6, { utr: t.utr });
    expect((await books()).net).toBe(650);
  });
});
