/* eslint-disable @typescript-eslint/no-explicit-any */
/** Why it was bought: goods, a cost, or an asset; and goods not yet sold are stock, never a cost (real Postgres; mock readers). */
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
async function gstBill(seller: string, caption: string, taxable: number, tax: number, no: string) {
  const [c] = await withFirm(firmId, (tx) => tx.insert(captures).values({ firmId, clientId: g.clientId, clientGroupId: g.groupId, waMessageId: `PP${randomUUID().slice(0, 12)}`, messageTs: MSG_TS, kind: 'image', caption, status: 'extracted' } as never).returning());
  const [t] = await withFirm(firmId, (tx) => tx.insert(transactions).values({
    firmId, clientId: g.clientId, clientGroupId: g.groupId, captureId: c!.id, shortId: randomUUID().slice(0, 8).toUpperCase(), amountPaise: P(taxable + tax), txnAt: new Date('2026-10-05T06:30:00Z'), direction: 'outflow', provider: 'other', txnStatus: 'success',
    source: 'bill', reviewState: 'auto_approved', payMode: 'unknown', partyName: seller, billNo: no, billKind: 'purchase', narration: caption, extractionRaw: { caption: { purpose: caption, caption } },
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
    return { stock: pl.closingStockPaise / 100, open: pl.openingStockPaise / 100, cogs, gross: pl.grossProfitPaise / 100, net: pl.netProfitPaise / 100, cost,
      asset: (name: string) => (bs.assets.groups.find((x: any) => x.groupName === 'Fixed Assets')?.ledgers.find((l: any) => l.ledgerName === name)?.amountPaise ?? 0) / 100,
      bal: (name: string) => (tb.rows.find((r: any) => r.ledgerName === name)?.closingPaise ?? 0) / 100 };
  }) as Promise<any>;
}

describe('goods are stock until they are sold', () => {
  it('1. bought, not sold: all of it is stock, nothing is a cost', async () => {
    await fresh();
    expect((await buy('purchase of materials', 150)).v).toBe(`purchase | Cr ${HDFC} 150 | Dr Purchases 150`);
    expect(await books()).toMatchObject({ stock: 150, cogs: 0, gross: 0, net: 0 });
  });
  it('2. part sold: the cost given is the cost of sales, the rest stays in stock', async () => {
    await fresh(); await buy('goods for resale', 150);
    await say('Cash sales 100', 6);
    expect(await books()).toMatchObject({ stock: 50, cogs: 100, gross: 0 }); // cost not told: never more than it was sold for
    expect(await say('Cost of goods sold 60', 6)).toBe('journal | Cr Purchases 60 | Dr Cost of Goods Sold 60');
    expect(await books()).toMatchObject({ stock: 90, cogs: 60, gross: 40, net: 40 });
  });
  it('3. all sold: no stock left, the whole cost against the sale', async () => {
    await fresh(); await buy('goods for resale', 150);
    await say('Cash sales 400', 8);
    expect(await books()).toMatchObject({ stock: 0, cogs: 150, gross: 250, net: 250 });
    await buy('goods for resale', 70, 9); // bought after the last sale: certainly still there
    expect(await books()).toMatchObject({ stock: 70, cogs: 150, net: 250 });
    expect(await books('2026-11-01', '2026-11-30')).toMatchObject({ open: 70, stock: 70, cogs: 0, net: 0 });
  });
  it('9 and 10. raw material: stock when bought, a cost when used', async () => {
    await fresh();
    expect((await buy('Purchase of raw materials', 500)).v).toBe(`purchase | Cr ${HDFC} 500 | Dr Purchases 500`);
    expect(await books()).toMatchObject({ stock: 500, cogs: 0 });
    expect(await say('Raw material consumed 200', 12)).toBe('journal | Cr Purchases 200 | Dr Raw Materials Consumed 200');
    expect(await books()).toMatchObject({ stock: 300, cogs: 200, net: -200 });
  });
});

describe('what was not bought to sell is never stock or cost of sales', () => {
  it.each([
    ['4', 'Employee refreshments purchase', 150, 'Staff Welfare'], ['5', 'Office stationery purchase', 250, 'Printing & Stationery'], ['6', 'Staff uniform purchase', 900, 'Staff Welfare'],
    ['11', 'Purchase of spare parts for machine repair', 700, 'Repairs & Maintenance'], ['-', 'Cleaning materials purchase', 120, 'Cleaning & Housekeeping'], ['-', 'Purchased internet connection', 999, 'Internet Charges'], ['-', 'purchased chairs for office', 900, 'Office Expenses'],
  ] as const)('%s. %s', async (_no, caption, amount, ledger) => {
    await fresh();
    expect((await buy(caption, amount)).v).toBe(`purchase | Cr ${HDFC} ${amount} | Dr ${ledger} ${amount}`);
    const b = await books();
    expect(b).toMatchObject({ stock: 0, cogs: 0, gross: 0, net: -amount }); expect(b.cost(new RegExp(ledger))).toBe(amount);
  });
  it.each([['7', 'Purchased laptop', 40000, 'Laptop'], ['8', 'Office furniture purchase', 25000, 'Furniture'], ['-', 'Machinery purchase', 90000, 'Machinery']] as const)('%s. %s is an asset', async (_no, caption, amount, ledger) => {
    await fresh();
    expect((await buy(caption, amount)).v).toBe(`purchase | Cr ${HDFC} ${amount} | Dr ${ledger} ${amount}`);
    const b = await books();
    expect(b).toMatchObject({ stock: 0, cogs: 0, net: 0 }); expect(b.asset(ledger)).toBe(amount);
  });
  it.each([['Purchased computer for office hdfc', 'Computer'], ['Bought laptop for office from sbi account', 'Laptop'], ['Purchased printer for office through gpay', 'Printer']] as const)('%s: where it was paid from does not make it an expense', async (caption, ledger) => {
    await fresh();
    expect((await buy(caption, 45000)).v).toBe(`purchase | Cr ${HDFC} 45000 | Dr ${ledger} 45000`);
  });
  it('a thing the client deals in is goods to it, unless it says it is for the office', async () => {
    await newClient('Sri Laptop World');
    expect((await buy('Purchased laptop', 40000)).v).toBe(`purchase | Cr ${HDFC} 40000 | Dr Purchases 40000`);
    expect((await buy('Purchased laptop for office', 41000)).v).toBe(`purchase | Cr ${HDFC} 41000 | Dr Laptop 41000`);
  });
});

describe('GST, suppliers and doubles', () => {
  it('12. GST that can be claimed is kept out of the stock and the cost', async () => {
    await fresh();
    expect(await gstBill('Kovai Metals', 'goods for resale', 1000, 180, 'KM/1')).toBe('purchase | Cr Kovai Metals 1180 | Dr Input CGST 90 | Dr Input SGST 90 | Dr Purchases 1000');
    const b = await books();
    expect(b).toMatchObject({ stock: 1000, cogs: 0, net: 0 }); expect([b.bal('Input CGST'), b.bal('Kovai Metals')]).toEqual([90, -1180]);
  });
  it('13. GST that cannot be claimed (staff food) is part of the cost', async () => {
    await fresh();
    expect(await gstBill('Annapoorna Hotels', 'Purchased food for employees', 1000, 50, 'AH/9')).toBe('purchase | Cr Annapoorna Hotels 1050 | Dr Staff Welfare 1050');
    const b = await books();
    expect(b).toMatchObject({ stock: 0, cogs: 0, net: -1050 }); expect(b.bal('Input CGST')).toBe(0);
  });
  it('14. the bill first, its payment later: one purchase, the supplier settled', async () => {
    await fresh();
    await gstBill('Kovai Mart', 'Purchase of material', 1000, 180, 'KV/7');
    expect((await buy('Purchase of material', 1180, 9)).v).toBe(`payment | Cr ${HDFC} 1180 | Dr Kovai Mart 1180`);
    const b = await books();
    expect(b).toMatchObject({ stock: 1000, cogs: 0 }); expect(b.bal('Kovai Mart')).toBe(0);
  });
  it('15. the same proof again adds no stock', async () => {
    await fresh();
    const { t } = await buy('goods for resale', 150);
    await buy('goods for resale', 150, 5, { utr: t.utr });
    expect(await books()).toMatchObject({ stock: 150, cogs: 0 });
  });
  it('16. only "purchase": asked, not guessed; the answer posts it', async () => {
    await fresh();
    for (const cap of ['Purchase amt', 'purchase']) { const { t, v } = await buy(cap, 110 + n++); expect([v, t.reviewState]).toEqual([null, 'needs_review']); }
  });
});
