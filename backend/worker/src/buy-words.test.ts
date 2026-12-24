/* eslint-disable @typescript-eslint/no-explicit-any */
/** Every way of saying "bought", in English, Tamil and Tanglish; and when it is not a purchase (real Postgres; mock readers). */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { MockExtractor, writeMockPng } from '@ledgerlens/core';
import { goodRaw } from '@ledgerlens/core/testutil';
import { and, bankAccounts, captures, closeAppDb, deCapturePostings, deCompanies, deLedgers, deVoucherEntries, deVouchers, entryProofs, eq, transactions, withFirm, transactionEdits } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { ingestMedia } from './processors/ingest';
import { processExtract } from './processors/extract';
import { parseTextCapture } from './processors/parse-text';
import { booksSync } from './processors/books-sync';

vi.mock('server-only', () => ({}));
const CLIENT = 'Sowndarya Vadavalli CVS';
const MSG_TS = new Date('2026-10-12T06:30:00Z');
const deps = { primary: new MockExtractor({ modelName: 'claude-haiku-5-5' }), fallback: new MockExtractor({ modelName: 'claude-sonnet-5-5' }) };
const HDFC = 'HDFC Bank XX4321';

const DE = '@ledgerlens/modules/data-entry/server';
let AB: any, R: any, BUNDLE: any, DB: any;
let firmId = '', ownerId = '';
let g: Awaited<ReturnType<typeof makeGroup>>;
async function newClient(name = CLIENT) {
  g = await makeGroup(firmId, { clientName: name });
  await withFirm(firmId, (tx) => tx.insert(bankAccounts).values({ firmId, clientId: g.clientId, kind: 'bank', bankName: 'HDFC Bank', accountMasked: 'XX4321', last4: '4321' }));
}
beforeAll(async () => {
  ({ firmId, ownerId } = await makeFirm());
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
async function gstBill(seller: string, caption: string, taxable: number, tax: number, no: string, day = 5) {
  const [c] = await withFirm(firmId, (tx) => tx.insert(captures).values({ firmId, clientId: g.clientId, clientGroupId: g.groupId, waMessageId: `PP${randomUUID().slice(0, 12)}`, messageTs: MSG_TS, kind: 'image', caption, status: 'extracted' } as never).returning());
  const [t] = await withFirm(firmId, (tx) => tx.insert(transactions).values({
    firmId, clientId: g.clientId, clientGroupId: g.groupId, captureId: c!.id, shortId: randomUUID().slice(0, 8).toUpperCase(), amountPaise: P(taxable + tax), txnAt: new Date(`2026-10-${String(day).padStart(2, '0')}T06:30:00Z`), direction: 'outflow', provider: 'other', txnStatus: 'success',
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
    return { liab: bs.liabilities.groups.find((x: any) => x.groupName === 'Advances from customers')?.amountPaise / 100 || 0, stock: pl.closingStockPaise / 100, open: pl.openingStockPaise / 100, cogs, gross: pl.grossProfitPaise / 100, net: pl.netProfitPaise / 100, cost,
      asset: (name: string) => (bs.assets.groups.find((x: any) => x.groupName === 'Fixed Assets')?.ledgers.find((l: any) => l.ledgerName === name)?.amountPaise ?? 0) / 100,
      bal: (name: string) => (tb.rows.find((r: any) => r.ledgerName === name)?.closingPaise ?? 0) / 100 };
  }) as Promise<any>;
}



describe('a purchase, however it is said', () => {
  it.each([
    ['Buy of goods', 'Purchases'], ['Bought goods', 'Purchases'], ['Purchase of materials', 'Purchases'], ['Buy materials', 'Purchases'], ['Procured materials', 'Purchases'], ['bougt goods', 'Purchases'], ['purchsed materials', 'Purchases'],
    ['Buying office items', 'Office Expenses'], ['Purchased office stationery', 'Printing & Stationery'], ['Company bought refreshments for employees', 'Staff Welfare'], ['Bought laptop for office', 'Laptop'], ['Company bought furniture', 'Furniture'], ['Acquired machinery', 'Machinery'],
    ['Vaanginom materials', 'Purchases'], ['Porul vaanginom', 'Purchases'], ['Saaman vaanginom', 'Purchases'], ['staff ku tea vaanginom', 'Staff Welfare'], ['laptop vaanginen', 'Laptop'],
    ['பொருட்கள் வாங்கினோம்', 'Purchases'], ['மூலப்பொருள் வாங்கியிருக்கிறோம்', 'Purchases'], ['லேப்டாப் வாங்கினேன்', 'Laptop'], ['ஊழியர்களுக்கு டீ வாங்கினோம்', 'Staff Welfare'], ['materials வாங்கியது', 'Purchases'],
  ] as const)('%s → Purchase, %s', async (caption, ledger) => {
    await fresh();
    expect((await buy(caption, 9000)).v).toBe(`purchase | Cr ${HDFC} 9000 | Dr ${ledger} 9000`);
    expect(await say(`${caption} 8000`, 6)).toBe(`purchase | Cr Bank (not known yet) 8000 | Dr ${ledger} 8000`);
    const b = await books(), goods = ledger === 'Purchases', asset = ['Laptop', 'Furniture', 'Machinery'].includes(ledger);
    expect(b).toMatchObject({ stock: goods ? 17000 : 0, cogs: 0, net: goods || asset ? 0 : -17000 }); if (asset) expect(b.asset(ledger)).toBe(17000);
  }, 40_000);
  it.each([['Company purchase'], ['வாங்கினோம்'], ['vaanginom']])('"%s" does not say what: asked', async (caption) => {
    await fresh(); const { t, v } = await buy(caption, 500); expect([v, t.reviewState]).toEqual([null, 'needs_review']);
  });
});

describe('"bought" that is no new purchase', () => {
  it.each([['Planning to buy a laptop 40000'], ['Quotation for goods to buy 900'], ['Want to buy materials 800'], ['laptop vaanganum 40000'], ['Returned goods to supplier 300'], ['Customer bought goods from us 700']])('%s: nothing posted', async (body) => {
    await fresh(); expect(await say(body, 6)).toBeNull();
  });
  it('a customer buying from the client is a sale', async () => {
    await fresh();
    expect(await say('Mani bought goods from us 700', 6)).toBe('sales | Cr Sales 700 | Dr Mani 700');
    expect((await got('Customer bought goods from us', 800, 'Uma')).v).toBe(`sales | Cr Sales 800 | Dr ${HDFC} 800`);
  });
  it('money taken is not goods: a loan, an advance', async () => {
    await fresh();
    for (const m of ['Ravi kitta kadan vaanginom 5000', 'பணம் வாங்கினோம் 600']) expect((await say(m, 6)) ?? '').not.toContain('Purchases');
  });
  it('goods sent back to a named supplier: a debit note', async () => {
    await fresh();
    await gstBill('Kovai Mart', 'Bought goods', 1000, 0, 'K/1');
    expect(await say('Returned goods to Kovai Mart 200', 8)).toMatch(/^debit_note \| Cr Purchase(s| Returns) 200 \| Dr Kovai Mart 200$/);
    const b = await books(); expect(b).toMatchObject({ stock: 800, cogs: 0 }); expect(b.bal('Kovai Mart')).toBe(-800);
  });
  it('the bill in Books already: its payment settles the supplier, in any words', async () => {
    for (const caption of ['Bought goods', 'Buy materials', 'porul vaanginom', 'Paid for goods already purchased']) {
      await fresh();
      expect(await gstBill('Kovai Mart', 'Bought goods', 1000, 180, 'K/2')).toBe('purchase | Cr Kovai Mart 1180 | Dr Input CGST 90 | Dr Input SGST 90 | Dr Purchases 1000');
      expect((await buy(caption, 1180, 9)).v, caption).toBe(`payment | Cr ${HDFC} 1180 | Dr Kovai Mart 1180`);
      const b = await books(); expect(b).toMatchObject({ stock: 1000, cogs: 0 }); expect([b.bal('Kovai Mart'), b.bal('Input CGST')]).toEqual([0, 90]);
    }
  }, 60_000);
  it('the same proof twice is one purchase', async () => {
    await fresh(); const { t } = await buy('Buy of goods', 450); await buy('Buy of goods', 450, 5, { utr: t.utr });
    expect((await books()).stock).toBe(450);
  });
});

const OWNER = '@ledgerlens/modules/owner/server/questions';
describe('User login: the answer to a photo question', () => {
  const owner = () => ({ firmId, clientId: g.clientId, clientName: 'V', impersonating: false, user: { id: ownerId, name: 'V', email: 'v@test.local' }, role: 'owner', firm: { kind: 'user', settings: { max_amount_paise: 10_000_000_000 } }, db: (fn: any) => withFirm(firmId, fn), can: () => true });
  const answer = async (id: string, narration: string) => { const Q: any = await import(OWNER); await Q.answerQuestion(owner(), id, { action: 'confirm', narration }); await sync(); return voucher(id); };
  it('what it was for, typed there, decides the account over the old caption', async () => {
    for (const [said, ledger] of [['Purchase amt employee', 'Staff Welfare'], ['stationery purchase', 'Printing & Stationery'], ['goods for sale', 'Purchases'], ['raw material', 'Purchases'], ['office stationery', 'Printing & Stationery']] as const) {
      await fresh();
      const { t, v } = await buy('Purchase amt', 10); expect([v, t.reviewState]).toEqual([null, 'needs_review']);
      expect(await answer(t.id, said), said).toBe(`purchase | Cr ${HDFC} 10 | Dr ${ledger} 10`);
    }
  }, 60_000);
  it('an answered entry that still carries its old doubt is posted by the answer', async () => {
    await fresh();
    const { t } = await buy('Purchase amt', 10);
    await withFirm(firmId, async (tx) => {
      await tx.insert(transactionEdits).values({ firmId, transactionId: t.id, userId: ownerId, field: 'narration', oldValue: 'Purchase amt', newValue: 'Purchase amt employee' });
      await tx.update(transactions).set({ narration: 'Purchase amt employee', reviewState: 'approved', reviewedBy: ownerId, validationFlags: ['LEDGER_UNCLEAR'] }).where(eq(transactions.id, t.id));
    });
    await sync();
    expect(await voucher(t.id)).toBe(`purchase | Cr ${HDFC} 10 | Dr Staff Welfare 10`);
  }, 60_000);
  it('an answer Books still cannot use is asked again with the reason, never lost', async () => {
    await fresh();
    const { t } = await buy('Purchase amt', 10);
    const v = await answer(t.id, 'xyz');
    const Q: any = await import(OWNER);
    const open = await Q.listQuestions(owner());
    expect(!!v || open.some((q: any) => q.id === t.id && q.problems.length === 1)).toBe(true);
    expect(await Q.questionCount(owner())).toBe(v ? 0 : 1);
    if (!v) { expect(await answer(t.id, 'goods for sale')).toContain('Dr Purchases 10'); expect(await Q.questionCount(owner())).toBe(0); }
  }, 60_000);
});
