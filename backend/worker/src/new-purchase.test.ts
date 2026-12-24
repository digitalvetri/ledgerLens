/** Purchase or Payment? What a message bought, against what it paid off (real Postgres; mock readers, no paid calls). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { MockExtractor, writeMockPng } from '@ledgerlens/core';
import { billRaw, goodRaw } from '@ledgerlens/core/testutil';
import { bankAccounts, captures, closeAppDb, deCapturePostings, deLedgers, deVoucherEntries, deVouchers, entryProofs, eq, sql, transactions, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { ingestMedia } from './processors/ingest';
import { processExtract } from './processors/extract';
import { parseTextCapture } from './processors/parse-text';
import { booksSync } from './processors/books-sync';

const CLIENT = 'Sowndarya Vadavalli CVS';
const MSG_TS = new Date('2026-10-12T06:30:00Z');
const deps = { primary: new MockExtractor({ modelName: 'claude-haiku-5-5' }), fallback: new MockExtractor({ modelName: 'claude-sonnet-5-5' }) };
const HDFC = 'HDFC Bank XX4321';

let firmId = '';
let g: Awaited<ReturnType<typeof makeGroup>>;
async function newClient(name = CLIENT) {
  g = await makeGroup(firmId, { clientName: name });
  await withFirm(firmId, (tx) => tx.insert(bankAccounts).values({ firmId, clientId: g.clientId, kind: 'bank', bankName: 'HDFC Bank', accountMasked: 'XX4321', last4: '4321' }));
}
beforeAll(async () => {
  ({ firmId } = await makeFirm());
  await newClient();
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
async function sendText(body: string, over: Partial<typeof captures.$inferInsert> = {}) {
  const [c] = await withFirm(firmId, (tx) => tx.insert(captures).values({
    firmId, clientId: g.clientId, clientGroupId: g.groupId, waMessageId: `WM${randomUUID().slice(0, 12)}`, messageTs: MSG_TS, kind: 'text', textBody: body, status: 'queued', ...over,
  }).returning());
  return { c: c!, out: await parseTextCapture(firmId, c!.id) };
}
const entryOf = async (captureId: string) => (await withFirm(firmId, (tx) => tx.select({ t: transactions }).from(entryProofs).innerJoin(transactions, eq(transactions.id, entryProofs.transactionId)).where(eq(entryProofs.captureId, captureId))))[0]?.t;
const entries = () => withFirm(firmId, (tx) => tx.select().from(transactions).where(eq(transactions.clientId, g.clientId)));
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
const voucherOfCapture = async (id: string) => voucher((await entryOf(id))!.id);
const TRIAL = async () => withFirm(firmId, async (tx) => new Map(((await tx.execute(sql`
  select l.name, sum(case when e.entry_type = 'dr' then e.amount_paise else -e.amount_paise end)::bigint / 100 as bal
    from de_voucher_entries e join de_vouchers v on v.id = e.voucher_id and v.status = 'active' and v.deleted_at is null
    join de_ledgers l on l.id = e.ledger_id join de_companies c on c.id = v.company_id where c.client_id = ${g.clientId} group by l.name`)) as unknown as { name: string; bal: string }[]).map((r) => [r.name, Number(r.bal)])));
const paid = async (amount: string, payee: string | null, caption: string) => { const { c } = await sendImage(await shot(amount, payee), caption); await sync(); return c.id; };
const material = (total: string, no: string, seller: string, buyer: string | null = CLIENT) => writeMockPng(billRaw({
  merchant_name: seller, buyer_name: buyer, bill_no: no, bill_date: '09 Oct 2026', total_amount: total, totals_seen: [total],
}), { seed: seed++ });
const bill = async (total: string, no: string, seller: string, caption: string | null = null, buyer: string | null = CLIENT) => { const { c } = await sendImage(await material(total, no, seller, buyer), caption); await sync(); return c.id; };

describe('a new purchase is a Purchase voucher; a Payment settles one', () => {
  it('"Purchase of material" on a payment photo: one Purchase, paid from the bank', async () => {
    const id = await paid('1,500', 'Ravi', 'Purchase of material');
    expect(await voucherOfCapture(id)).toBe(`purchase | Cr ${HDFC} 1500 | Dr Purchases 1500`);
  });
  it('with the supplier named, and with an item named', async () => {
    expect(await voucherOfCapture(await paid('1,600', 'Vel Agencies', 'Purchase of material from Vel Agencies'))).toBe(`purchase | Cr ${HDFC} 1600 | Dr Purchases 1600`);
    expect(await voucherOfCapture(await paid('1,700', 'Toy World', 'Toy purchase'))).toBe(`purchase | Cr ${HDFC} 1700 | Dr Purchases 1700`);
  });
  it('"Purchase amt" does not say what was bought or why: asked', async () => {
    expect(await voucherOfCapture(await paid('110', 'HOT BAKES', 'Purchase amt'))).toBeNull();
  });
  it('"Purchase of material" with the supplier\'s bill, not paid: the supplier is owed', async () => {
    expect(await voucherOfCapture(await bill('4,000', 'KM/1', 'Kovai Metals', 'Purchase of material'))).toBe('purchase | Cr Kovai Metals 4000 | Dr Purchases 4000');
  });
  it('the bill is in Books: paying it is a Payment, and nothing is bought twice', async () => {
    expect(await voucherOfCapture(await paid('4,000', 'Kovai Metals', 'Purchase of material'))).toBe(`payment | Cr ${HDFC} 4000 | Dr Kovai Metals 4000`);
    expect((await TRIAL()).get('Kovai Metals')).toBe(0);
  });
  it('a bill that does not print the buyer is still a purchase when the message says so', async () => {
    expect(await voucherOfCapture(await bill('3,300', 'NT/7', 'Namakkal Traders', 'Purchase of material', null))).toMatch(/^purchase \| Cr .* 3300 \| Dr Purchases 3300$/);
  });
  it('that bill is paid: the next purchase from them is new', async () => {
    expect(await voucherOfCapture(await paid('900', 'Kovai Metals', 'Purchase of material'))).toBe(`purchase | Cr ${HDFC} 900 | Dr Purchases 900`);
  });
  it('the payment comes first, its bill later: the purchase stays one', async () => {
    const p = await paid('5,200', 'Salem Steels', 'Purchase of material');
    expect(await voucherOfCapture(p)).toBe(`purchase | Cr ${HDFC} 5200 | Dr Purchases 5200`);
    const before = (await TRIAL()).get('Purchases');
    const b = await bill('5,200', 'SS/9', 'Salem Steels');
    expect(await voucherOfCapture(b)).toBe('purchase | Cr Salem Steels 5200 | Dr Purchases 5200');
    expect(await voucherOfCapture(p)).toBe(`payment | Cr ${HDFC} 5200 | Dr Salem Steels 5200`);
    const t = await TRIAL();
    expect([t.get('Purchases'), t.get('Salem Steels')]).toEqual([before, 0]);
    expect(await sync()).toMatchObject({ posted: 0, cancelled: 0 }); // and it settles there
  });
  it('an advance, a bill payment and a plumber are Payments', async () => {
    expect(await voucherOfCapture(await paid('2,000', 'Erode Mills', 'Advance paid to Erode Mills for material'))).toBe(`payment | Cr ${HDFC} 2000 | Dr Erode Mills 2000`);
    expect(await voucherOfCapture(await paid('2,100', 'Karur Mills', 'Paid Karur Mills against previous bill'))).toBe(`payment | Cr ${HDFC} 2100 | Dr Karur Mills 2100`);
    expect(await voucherOfCapture(await paid('700', 'Mani', 'Payment made to plumber for work'))).toMatch(/^payment \| /);
  });
  it('money from a customer is a Receipt, never a second sale', async () => {
    const s = await sendText('Sold goods 12000 to Arun Stores on credit'); await sync();
    expect(await voucherOfCapture(s.c.id)).toBe('sales | Cr Sales 12000 | Dr Arun Stores 12000');
    const { c } = await sendImage(await shot('12,000', CLIENT, { payer: { name: 'Arun Stores', vpa: null, account_masked: null, bank: 'Axis Bank' }, payee: { name: CLIENT, vpa: 'cvs@okhdfc', account_masked: 'XXXX4321', bank: 'HDFC Bank' }, screenshot_perspective: 'receiver' } as never), 'Received money from Arun Stores'); await sync();
    expect(await voucherOfCapture(c.id)).toBe(`receipt | Cr Arun Stores 12000 | Dr ${HDFC} 12000`);
    expect((await TRIAL()).get('Arun Stores')).toBe(0);
  });
  it('an unclear caption and goods with no bill yet invent nothing', async () => {
    const { c } = await sendImage(await shot('650', 'Suresh'), 'print amt'); await sync();
    const v = await voucher((await entryOf(c.id))!.id);
    expect([v, (await entryOf(c.id))!.reviewState]).toEqual([null, 'needs_review']);
    const m = await sendText('Material received, invoice pending'); await sync();
    expect((await entries()).some((t) => t.captureId === m.c.id && t.reviewState !== 'needs_review')).toBe(false);
  });
  it('the Trial Balance agrees', async () => {
    expect([...(await TRIAL()).values()].reduce((a, b) => a + b, 0)).toBe(0);
  });
});
