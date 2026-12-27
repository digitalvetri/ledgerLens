/**
 * WhatsApp message or caption → Ledger entry → Books voucher, for every kind of voucher (real Postgres + RLS, Redis,
 * S3; mock AI readers, no paid calls). Each case checks the posted voucher itself: its type, its debit and credit
 * ledgers and amounts; the last ones check the Trial Balance, Profit & Loss and Balance Sheet made from them.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { MockExtractor, writeMockPng } from '@ledgerlens/core';
import { billRaw, goodRaw, otherRaw } from '@ledgerlens/core/testutil';
import { and, bankAccounts, captures, closeAppDb, deCapturePostings, deCompanies, deLedgers, deVoucherEntries, deVouchers, entryProofs, eq, inArray, isNull, sql, transactions, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { ingestMedia } from './processors/ingest';
import { processExtract } from './processors/extract';
import { applyTextEdit, parseTextCapture } from './processors/parse-text';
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
async function text(body: string, over: Partial<typeof captures.$inferInsert> = {}) {
  const { c } = await sendText(body, over);
  await sync();
  const t = await entryOf(c.id);
  return t ? ((await voucher(t.id)) ?? `held: ${t.validationFlags.join(',') || (await postingError(t.id))}`) : 'not an entry';
}
async function image(file: Buffer, caption: string | null) {
  const { c } = await sendImage(file, caption);
  await sync();
  const t = await entryOf(c.id);
  return t ? ((await voucher(t.id)) ?? `held: ${t.validationFlags.join(',') || (await postingError(t.id))}`) : 'not an entry';
}
const postingError = async (txId: string) => (await withFirm(firmId, (tx) => tx.select().from(deCapturePostings).where(eq(deCapturePostings.transactionId, txId))))[0]?.error ?? 'nothing';
const activeVouchers = async () => {
  const [co] = await withFirm(firmId, (tx) => tx.select().from(deCompanies).where(and(eq(deCompanies.clientId, g.clientId), isNull(deCompanies.deletedAt))));
  return co ? withFirm(firmId, (tx) => tx.select().from(deVouchers).where(and(eq(deVouchers.tallyCompanyId, co.id), eq(deVouchers.status, 'active')))) : [];
};

describe('a typed message alone', () => {
  it.each([
    // the examples of the specification
    ['Client Sowndarya Vadavalli CVS advance to plumber Shanmugam 5000rs hdfc', `payment | Cr ${HDFC} 5000 | Dr Shanmugam 5000`],
    ['Paid 2000 for travel expenses to Kovai hdfc', `payment | Cr ${HDFC} 2000 | Dr Travelling Expenses 2000`],
    ['Paid 3000 to Kovai against previous bill hdfc', `payment | Cr ${HDFC} 3000 | Dr Kovai 3000`],
    ['Received 15000 from Kumar Traders through NEFT hdfc', `receipt | Cr Kumar Traders 15000 | Dr ${HDFC} 15000`],
    ['Paid 10000 for office rent cash', 'payment | Cr Cash 10000 | Dr Rent 10000'],
    ['Transferred 20000 from bank to cash', `contra | Cr ${HDFC} 20000 | Dr Cash 20000`],
    ['Monthly depreciation 3100', 'journal | Cr Accumulated Depreciation 3100 | Dr Depreciation 3100'],
    // contra, the other ways people write it
    ['withdrew 7100 cash from bank', `contra | Cr ${HDFC} 7100 | Dr Cash 7100`],
    ['i withdrawed 20900 as cash from bank', `contra | Cr ${HDFC} 20900 | Dr Cash 20900`],
    ['piad 1350 for petorl cash', 'payment | Cr Cash 1350 | Dr Fuel 1350'],
    ['purchsed materials 9300 from Vel Agencies on credt', 'purchase | Cr Vel Agencies 9300 | Dr Purchases 9300'],
    ['deposited 8100 cash in bank', `contra | Cr Cash 8100 | Dr ${HDFC} 8100`],
    // journals
    ['provision for audit fees 5100', 'journal | Cr Audit Fees Payable 5100 | Dr Audit Fees 5100'],
    // sales, purchase, returns
    ['Sold goods 12000 to Arun Stores on credit', 'sales | Cr Sales 12000 | Dr Arun Stores 12000'],
    ['cash sale 1500', 'sales | Cr Sales 1500 | Dr Cash 1500'],
    ['purchased raw materail 2000 for the company', `purchase | Cr Bank (not known yet) 2000 | Dr Purchases 2000`],
    ['Purchased materials 9000 from Vel Agencies on credit', 'purchase | Cr Vel Agencies 9000 | Dr Purchases 9000'],
    ['Sales return from Arun Stores 700', 'credit_note | Cr Arun Stores 700 | Dr Sales 700'],
    ['Purchase return to Vel Agencies 600', 'debit_note | Cr Purchases 600 | Dr Vel Agencies 600'],
    ['bad debts written off 1300 Arun Stores', 'journal | Cr Arun Stores 1300 | Dr Bad Debts 1300'],
    // money on a person's account
    ['paid balance 1100 to Shanmugam hdfc', `payment | Cr ${HDFC} 1100 | Dr Shanmugam 1100`],
    ['refunded 450 to Mani hdfc', `payment | Cr ${HDFC} 450 | Dr Mani 450`],
    ['Refund received 800 from Amazon hdfc', `receipt | Cr Amazon 800 | Dr ${HDFC} 800`],
    ['loan received 50000 from Raju hdfc', `receipt | Cr Raju Loan A/c 50000 | Dr ${HDFC} 50000`],
    ['gst paid 4400 hdfc', `payment | Cr ${HDFC} 4400 | Dr GST Payable 4400`],
    // Tamil written in English, and Tamil
    ['Murugesan ku advance 2500 kuduthom hdfc', `payment | Cr ${HDFC} 2500 | Dr Murugesan 2500`],
    ['Selvam kitta irundhu 4000 vanthuchu hdfc', `receipt | Cr Selvam 4000 | Dr ${HDFC} 4000`],
    ['vadagai 8300 kattiyachu cash', 'payment | Cr Cash 8300 | Dr Rent 8300'],
    ['வாடகை 8400 ரூபாய் கொடுத்தேன் cash', 'payment | Cr Cash 8400 | Dr Rent 8400'],
    // misspelt
    ['piad 1200 for petorl cash', 'payment | Cr Cash 1200 | Dr Fuel 1200'],
    ['recieved 6000 from Mani hdfc', `receipt | Cr Mani 6000 | Dr ${HDFC} 6000`],
    ['salry paid 9500 to Suresh cash', 'payment | Cr Cash 9500 | Dr Salary 9500'],
    ['petrol 520 cash', 'payment | Cr Cash 520 | Dr Fuel 520'],
    // no payment mode: posted, but no bank is made up
    ['Paid 2150 for diesel', 'payment | Cr Bank (not known yet) 2150 | Dr Fuel 2150'],
  ])('%s', async (body, want) => {
    expect(await text(body)).toBe(want);
  });

  it.each([
    ['will pay 700 to Ravi tomorrow', /LOOKS_LIKE_REQUEST/],
    ['paid 900 and 310 to Mani', /MULTI_AMOUNT/],
    ['advance paid 2600', /PARTY_MISSING/],
    ['sold goods 4100', /PARTY_MISSING/],
    ['loan emi paid 8800', /LEDGER_UNCLEAR/],
    ['sent 2 lakh from hdfc to sbi', /BANK_UNCLEAR/], // SBI is not a bank of this client
    ['withdrew 7200 cash from bank for labour', /LEDGER_UNCLEAR/],
    ['credit note 640', /NOTE_MEANING_UNCLEAR/],
    ['50 chairs for office', /DIRECTION_GUESSED/],
    ['office rent paid through bank', /AMOUNT_MISSING/],
  ])('held, never guessed: %s', async (body, why) => {
    expect(await text(body)).toMatch(why);
  });

  it('a date is never made up: the stated date is the voucher date', async () => {
    const { c } = await sendText('paid 2260 for diesel on 5/10/2026 cash');
    await sync();
    const t = (await entryOf(c.id))!;
    expect(await voucher(t.id)).toBe('payment | Cr Cash 2260 | Dr Fuel 2260');
    expect(t.txnAt!.toISOString().slice(0, 10)).toMatch(/2026-10-0[45]/);
  });

  it('a move to cash is right in both books, is one voucher, and is not money spent', async () => {
    const { c } = await sendText('withdrew 7300 cash from atm');
    await sync();
    const t = (await entryOf(c.id))!;
    const legs = (await entries()).filter((x) => x.transferId && x.transferId === t.transferId);
    expect(legs.map((l) => [l.direction, l.payMode]).sort()).toEqual([['inflow', 'cash'], ['outflow', 'unknown']]);
    const ps = await withFirm(firmId, (tx) => tx.select().from(deCapturePostings).where(inArray(deCapturePostings.transactionId, legs.map((l) => l.id))));
    expect(new Set(ps.map((p) => p.voucherId)).size).toBe(1);
  });
});

describe('a caption and its proof', () => {
  it.each([
    ['₹5,200.00', 'SHANMUGAM K', 'Client Sowndarya Vadavalli CVS advance to plumber Shanmugam 5200rs', `payment | Cr ${HDFC} 5200 | Dr Shanmugam 5200`],
    ['₹2,200.00', 'REDBUS', 'Paid 2200 for travel expenses to Kovai', `payment | Cr ${HDFC} 2200 | Dr Travelling Expenses 2200`],
    ['₹3,200.00', 'KOVAI TRADERS', 'Paid 3200 to Kovai against previous bill', `payment | Cr ${HDFC} 3200 | Dr Kovai 3200`],
    ['₹10,200.00', 'LAKSHMI R', 'Paid 10200 for office rent', `payment | Cr ${HDFC} 10200 | Dr Rent 10200`],
    ['₹2,240.00', 'MURUGESAN', 'Murugesan ku advance kuduthom 2240', `payment | Cr ${HDFC} 2240 | Dr Murugesan 2240`],
    ['₹1,240.00', 'INDIAN OIL', 'piad for petorl', `payment | Cr ${HDFC} 1240 | Dr Fuel 1240`],
    ['₹20,200.00', 'Self', 'Transferred from bank to cash', `contra | Cr ${HDFC} 20200 | Dr Cash 20200`],
    ['₹460.00', 'MANI S', 'refunded to Mani', `payment | Cr ${HDFC} 460 | Dr Mani 460`],
  ])('%s to %s, "%s"', async (amount, payee, caption, want) => {
    expect(await image(shot(amount, payee), caption)).toBe(want);
  });

  it('money received', async () => {
    const f = shot('₹15,200.00', null, { screenshot_perspective: 'receiver', payer: { name: 'Kumar Traders', vpa: null, account_masked: null, bank: 'Axis Bank' }, payee: { name: CLIENT, vpa: null, account_masked: 'XXXX4321', bank: 'HDFC Bank' } });
    expect(await image(f, 'Received 15200 from Kumar Traders through NEFT')).toBe(`receipt | Cr Kumar Traders 15200 | Dr ${HDFC} 15200`);
  });

  it('text alone and caption + screenshot give the same accounts', async () => {
    for (const [words, payee] of [['Paid 1710 to Selvan against previous bill hdfc', 'SELVAN M'], ['Paid 1720 for repair hdfc', 'ARUL M'], ['advance to Durai 1730 hdfc', 'DURAI P']] as const) {
      const typed = await text(words);
      const n = /\d{4}/.exec(words)![0];
      const pic = await image(shot(`₹${Number(n) + 100}.00`, payee), words.replace(n, String(Number(n) + 100)));
      expect(pic.replaceAll(String(Number(n) + 100), n)).toBe(typed);
    }
  });

  it('caption and screenshot disagree (amount, or person): held with the reason, not in Books', async () => {
    expect(await image(shot('₹4,321.00', 'RAVI'), 'paid 4000 to Ravi for repair')).toMatch(/CAPTION_AMOUNT_MISMATCH/);
    expect(await image(shot('₹4,322.00', 'BALAJI'), 'paid to Ravi for repair')).toMatch(/CAPTION_PARTY_MISMATCH/);
  });

  it('a faint screenshot with an unclear amount waits for a person, even when the caption gives the amount', async () => {
    const faint = { utr: null, field_confidence: { amount: 0.7, utr: 0, txn_datetime: 0.8, payer: 0.5, payee: 0.8, txn_status: 0.9 }, provider: 'bank_app' } as const;
    expect(await image(shot('₹5,610.00', 'Shanmugam M', faint), 'Expenses cvs advance 5610rs')).toMatch(/LOW_CONF_FIELD/);
  });

  it('several screenshots, each with its own caption: each is booked by its own words', async () => {
    const got = [];
    for (const [a, cap] of [['₹611.00', 'tea for staff'], ['₹612.00', 'petrol'], ['₹613.00', 'courier charges']] as const) got.push(await image(shot(a, 'SRI MART'), cap));
    expect(got[0]).toContain('Dr Staff Welfare 611');
    expect(got[1]).toContain('Dr Fuel 612');
    expect(got[2]).toMatch(/Dr Courier.* 613/);
  });

  it('a printed bill with a caption: posted; a handwritten one always goes to Review', async () => {
    const bill = (over: object, n: string) => writeMockPng(billRaw({ merchant_name: 'Sri Murugan Hardware', bill_no: n, bill_date: '10/10/2026', total_amount: '2,222.00', totals_seen: ['2,222.00'], pay_mode_printed: 'cash', ...over }), { seed: seed++ });
    expect(await image(bill({}, 'SMH/77'), 'repair materials for office')).toBe('payment | Cr Cash 2222 | Dr Repairs & Maintenance 2222');
    const { c } = await sendImage(bill({ handwritten: true, total_amount: '2,333.00', totals_seen: ['2,333.00'] }, 'SMH/78'), 'repair materials');
    expect((await entryOf(c.id))!.reviewState).toBe('needs_review');
  });

  it('a printed document of an unfamiliar kind is not put in Review and makes no entry', async () => {
    const { c, out } = await sendImage(writeMockPng(otherRaw(), { seed: seed++ }), null);
    expect(out.status).toBe('not_payment');
    expect(await entryOf(c.id)).toBeUndefined();
  });

  it('…but the caption on such a photo is not lost: a payment it reports is booked, with the photo attached', async () => {
    expect(await image(writeMockPng(otherRaw(), { seed: seed++ }), 'paid 815 cash for auto')).toBe('payment | Cr Cash 815 | Dr Travelling Expenses 815');
    expect((await sendImage(writeMockPng(otherRaw(), { seed: seed++ }), 'site photo 2')).out.status).toBe('not_payment');
  });
});

describe('a message and its proof, sent apart', () => {
  it('message first: the screenshot adds its facts, the message keeps its meaning — one entry, one voucher', async () => {
    const m = await sendText('Paid 5310 to Velan against previous bill');
    await sync();
    const id = (await entryOf(m.c.id))!.id;
    expect(await voucher(id)).toBe('payment | Cr Bank (not known yet) 5310 | Dr Velan 5310');
    const p = await sendImage(shot('₹5,310.00', 'VELAN R'), null);
    expect(p.out).toMatchObject({ transactionId: id });
    await sync();
    expect(await voucher(id)).toBe(`payment | Cr ${HDFC} 5310 | Dr Velan 5310`);
    const t = (await entryOf(m.c.id))!;
    expect(t.utr).toBe(String(utr));
    expect(t.txnAt!.toISOString().slice(0, 10)).toBe('2026-10-10'); // the verified date
    expect((await activeVouchers()).filter((v) => v.narration?.includes('5310')).length).toBe(1);
  });

  it('proof first: the message says what it was for, the entry is booked again as that — one entry, one voucher', async () => {
    const p = await sendImage(shot('₹5,320.00', 'RAMESH K'), null);
    await sync();
    const id = (await entryOf(p.c.id))!.id;
    expect(await voucher(id)).toContain('Dr Suspense A/c 5320');
    const before = (await activeVouchers()).length;
    const m = await sendText('paid 5320 to Ramesh for repair');
    expect(m.out).toMatchObject({ action: 'attach', transactionId: id });
    await sync();
    expect(await voucher(id)).toBe(`payment | Cr ${HDFC} 5320 | Dr Repairs & Maintenance 5320`);
    expect((await activeVouchers()).length).toBe(before);
  });

  it('a reply to the screenshot explains it, whoever it names; the same amount alone never joins two', async () => {
    const p = await sendImage(shot('₹5,330.00', 'XYZ SERVICES'), null);
    const m = await sendText('this is for office rent', { quotedMessageId: p.c.waMessageId });
    expect(m.out).toMatchObject({ action: 'attach' });
    await sync();
    expect(await voucherOfCapture(p.c.id)).toBe(`payment | Cr ${HDFC} 5330 | Dr Rent 5330`);
    const q = await sendImage(shot('₹5,340.00', 'PQR SERVICES'), null);
    expect((await sendText('paid 5340 for diesel', { messageTs: new Date('2026-10-10T08:00:00Z') })).out).toMatchObject({ action: 'ambiguous', reviewState: 'needs_review' });
    expect(q.out).toMatchObject({ status: 'extracted' });
  });

  it('a credit purchase typed first, then its bill: one purchase', async () => {
    const m = await sendText('purchased materials 9100 from Vetri Steels on credit');
    const id = (await entryOf(m.c.id))!.id;
    const f = writeMockPng(billRaw({ merchant_name: 'Vetri Steels', buyer_name: CLIENT, merchant_gstin: null, bill_no: 'VS/9', bill_date: '11/10/2026', total_amount: '9,100.00', totals_seen: ['9,100.00'], pay_mode_printed: null }), { seed: seed++ });
    const b = await sendImage(f, null);
    await sync();
    expect((await entryOf(b.c.id))!.id).toBe(id);
    expect(await voucher(id)).toBe('purchase | Cr Vetri Steels 9100 | Dr Purchases 9100');
  });

  it('a journal is never joined to a payment of the same amount', async () => {
    const p = await sendImage(shot('₹3,140.00', 'SRI MART'), 'repair');
    const m = await sendText('monthly depreciation 3140');
    expect((await entryOf(m.c.id))!.id).not.toBe((await entryOf(p.c.id))!.id);
  });

  it('the same message or the same screenshot twice: never a second voucher', async () => {
    const before = (await activeVouchers()).length;
    await text('paid 5410 for diesel cash');
    expect(await text('Paid 5410 for diesel cash')).toMatch(/POSSIBLE_SAME_PAYMENT/);
    const f = shot('₹5,420.00', 'SRI MART');
    await sendImage(f, 'repair');
    await sendImage(f, 'repair');
    await sync();
    await sync();
    // the two new payments only (and whatever earlier cases had waiting to be posted)
    const rows = (await entries()).filter((t) => t.amountPaise === 541_000 || t.amountPaise === 542_000);
    const posted = await Promise.all(rows.map((r) => voucher(r.id)));
    expect(posted.filter(Boolean).length).toBe(2);
    expect((await activeVouchers()).length).toBeGreaterThanOrEqual(before + 2);
  });

  it('an edited message is read again by the same rules', async () => {
    const { c } = await sendText('paid 5510 for diesel cash');
    await sync();
    await applyTextEdit(firmId, c.id, 'paid 5510 for office rent cash');
    await sync();
    expect(await voucherOfCapture(c.id)).toBe('payment | Cr Cash 5510 | Dr Rent 5510');
  });
});

describe('Books', () => {
  it("the books' own ledgers are used; a name that could be two parties waits", async () => {
    await newClient('Ledger Client');
    await text('purchased materials 100 from Kovai Traders on credit');
    expect(await text('paid 60 to Kovai against previous bill cash')).toBe('payment | Cr Cash 60 | Dr Kovai Traders 60');
    await text('purchased materials 200 from Kovai Steels on credit');
    expect(await text('paid 70 to Kovai against previous bill cash')).toMatch(/More than one party/);
    // the one already posted stands
    const t = (await entries()).find((x) => x.amountPaise === 6_000)!;
    expect(await voucher(t.id)).toBe('payment | Cr Cash 60 | Dr Kovai Traders 60');
  });

  it('a voucher already in Books is not posted again when Books learns more about a person', async () => {
    await newClient('Steady Client');
    const a = await sendText('paid 300 to Muthu cash');
    await sync();
    const id = (await entryOf(a.c.id))!.id;
    const first = await voucher(id);
    expect(first).toBe('payment | Cr Cash 300 | Dr Suspense A/c 300');
    await text('advance to Muthu 400 cash');
    expect(await text('paid balance 500 to Muthu cash')).toBe('payment | Cr Cash 500 | Dr Muthu 500');
    const r = await sync();
    expect(r).toMatchObject({ posted: 0, cancelled: 0 });
    expect(await voucher(id)).toBe(first);
  });

  it('a posting that fails keeps the entry and posts once when the cause is gone', async () => {
    await newClient('Retry Client');
    await text('paid 100 for diesel cash');
    const co = eq(deCompanies.clientId, g.clientId);
    await withFirm(firmId, (tx) => tx.update(deCompanies).set({ booksBeginFrom: '2026-11-01' }).where(co));
    const { c } = await sendText('paid 222 for tea cash');
    await sync();
    const id = (await entryOf(c.id))!.id;
    expect(await voucher(id)).toBeNull();
    expect(await postingError(id)).not.toBe('nothing');
    await withFirm(firmId, (tx) => tx.update(deCompanies).set({ booksBeginFrom: '2026-04-01' }).where(co));
    await sync();
    await sync();
    expect(await voucher(id)).toBe('payment | Cr Cash 222 | Dr Staff Welfare 222');
    expect((await activeVouchers()).length).toBe(2);
  });

  it('Trial Balance, Profit & Loss and Balance Sheet come out right', async () => {
    await newClient('Report Client');
    for (const m of [
      'capital introduced 100000 hdfc', 'withdrew 20000 cash from bank', 'Purchased materials 9000 from Vel Agencies on credit', 'Sold goods 12000 to Arun Stores on credit',
      'Received 5000 from Arun Stores hdfc', 'paid 4000 to Vel Agencies against previous bill cash', 'Paid 1000 for office rent cash', 'Monthly depreciation 300', 'Sales return from Arun Stores 700', 'Purchase return to Vel Agencies 600',
    ]) expect(await text(m), m).not.toMatch(/held|not an entry/);
    const [co] = await withFirm(firmId, (tx) => tx.select().from(deCompanies).where(eq(deCompanies.clientId, g.clientId)));
    const bal = await withFirm(firmId, (tx) => tx.select({ n: deLedgers.name, b: sql<string>`sum(case when ${deVoucherEntries.entryType} = 'dr' then ${deVoucherEntries.amountPaise} else -${deVoucherEntries.amountPaise} end)` })
      .from(deVoucherEntries).innerJoin(deVouchers, eq(deVouchers.id, deVoucherEntries.voucherId)).innerJoin(deLedgers, eq(deLedgers.id, deVoucherEntries.ledgerId))
      .where(and(eq(deVouchers.tallyCompanyId, co!.id), eq(deVouchers.status, 'active'))).groupBy(deLedgers.name));
    const of = Object.fromEntries(bal.map((r) => [r.n, Number(r.b) / 100]));
    expect(of).toEqual({
      'Capital A/c': -100000, [HDFC]: 85000, Cash: 15000, 'Vel Agencies': -4400, 'Arun Stores': 6300, Purchases: 8400, Sales: -11300, Rent: 1000, Depreciation: 300, 'Accumulated Depreciation': -300,
    });
    // the reports themselves, from the Books report service
    const load = (m: string) => import(`@ledgerlens/modules/data-entry/server/${m}`) as Promise<Record<string, never>>;
    const { BookkeepingReportService: R } = (await load('services/BookkeepingReportService')) as unknown as { BookkeepingReportService: Record<string, (...a: unknown[]) => Promise<Record<string, unknown>>> };
    const { inBooks, session } = (await load('autoBooks')) as unknown as { inBooks<T>(f: string, fn: () => Promise<T>): Promise<T>; session(f: string): unknown };
    const s = session(firmId);
    const tb = JSON.parse(JSON.stringify(await inBooks(firmId, () => R.trialBalance!(s, co!.id, {}))));
    const pl = JSON.parse(JSON.stringify(await inBooks(firmId, () => R.profitAndLoss!(s, co!.id, {}))));
    const bs = JSON.parse(JSON.stringify(await inBooks(firmId, () => R.balanceSheet!(s, co!.id, {}))));
    expect(tb.totals.balanced).toBe(true);
    expect(tb.totals.closingDebitPaise).toBe(tb.totals.closingCreditPaise);
    // Sales 11,300 − Purchases 8,400 − Rent 1,000 − Depreciation 300
    expect(pl.netProfitPaise).toBe(160_000);
    expect(bs).toMatchObject({ balanced: true, differencePaise: 0, netProfitPaise: 160_000 });
  });
});

describe('a bank transfer screenshot (NEFT / RTGS) with the bank\'s own reference', () => {
  it('is entered, and the same transfer sent again is a duplicate', async () => {
    await newClient('Transfer Ref Traders');
    const neft = { provider: 'bank_app' as const, utr: 'SBIN525123456789', upi_txn_id: null, payer: { name: 'Transfer Ref Traders', vpa: null, account_masked: 'XXXX4321', bank: 'HDFC Bank' } };
    const a = await sendImage(await shot('6,150', 'Murugan', neft), 'advance to plumber Murugan -6,150/-(A/c)');
    expect(a.out).toMatchObject({ reviewState: 'auto_approved' });
    expect((await entryOf(a.c.id))).toMatchObject({ partyName: 'Murugan', upiTxnId: 'SBIN525123456789' });
    const b = await sendImage(await shot('6,150', 'Murugan', neft), 'plumber advance');
    expect(b.out).toMatchObject({ reviewState: 'duplicate' });
  });
});

describe('a customer pays an earlier bill, and the caption also says what was sold', () => {
  it('is on the customer, never income named after the work', async () => {
    await newClient('Old Bill Interiors');
    expect(await text('Sold goods 64,000 to Lakshmi Narayanan on credit')).toMatch(/Dr Lakshmi Narayanan 64000/);
    const from = { screenshot_perspective: 'receiver' as const, payer: { name: 'Lakshmi Narayanan', vpa: null, account_masked: null, bank: 'Axis Bank' }, payee: { name: 'Old Bill Interiors', vpa: null, account_masked: 'XXXX4321', bank: 'HDFC Bank' } };
    expect(await image(await shot('40,000', null, from), 'Lakshmi Narayanan lake view flat old bill 017 part amount +40,000/-(A/c)')).toBe(`receipt | Cr Lakshmi Narayanan 40000 | Dr ${HDFC} 40000`);
    expect(await image(await shot('24,000', null, from), 'Lakshmi Narayanan lake view flat bill amount +24,000/-(A/c)')).toBe(`receipt | Cr Lakshmi Narayanan 24000 | Dr ${HDFC} 24000`);
  });
});

describe('work done by a tradesperson', () => {
  it('is Labour Charges, not an expense named after the job', async () => {
    const a = await sendImage(await shot('5,350', 'Iqbal'), 'Expenses: Client Lotus villa false ceiling wiring work to electrician Iqbal -5,350/-(A/c)');
    await sync();
    expect(await voucherOfCapture(a.c.id)).toMatch(/Dr Labour Charges 5350/);
  });
});

describe('a cheque photo with a caption', () => {
  it('is entered on the date written on the cheque, in the account the caption names', async () => {
    await newClient('Cheque Photo Traders');
    await withFirm(firmId, (tx) => tx.insert(bankAccounts).values({ firmId, clientId: g.clientId, kind: 'bank', bankName: 'Pandian Grama Bank', accountMasked: 'XX7001', last4: '7001', calledAs: 'Pandian bank' }));
    const cheque = writeMockPng({ ...otherRaw(), amount: '31,000/-', txn_datetime: '05/10/2026', field_confidence: { amount: 0.95, txn_datetime: 0.95 } }, { seed: seed++ });
    const { c } = await sendImage(cheque, 'Cheque received from Arun Stores for old bill 44, deposited in Pandian bank 31,000/-');
    await sync();
    expect(await voucherOfCapture(c.id)).toMatch(/^receipt \| Cr Arun Stores 31000 \| Dr Pandian/);
    expect((await entryOf(c.id))!.txnAt!.toISOString().slice(0, 10)).toMatch(/^2026-10-0[45]$/);
  });
});

describe('the caption adds a place or the work to the name on the screenshot', () => {
  it('stays on the person\'s own account', async () => {
    await newClient('Same Person Interiors');
    expect(await text('Sold goods 50,000 to Harish R on credit')).toMatch(/Dr Harish R 50000/);
    const from = (name: string) => ({ screenshot_perspective: 'receiver' as const, payer: { name, vpa: null, account_masked: null, bank: 'Axis Bank' }, payee: { name: 'Same Person Interiors', vpa: null, account_masked: 'XXXX4321', bank: 'HDFC Bank' } });
    expect(await image(await shot('20,000', null, from('Harish R')), 'Received: Harish lake view kitchen part payment against bill 9 +20,000/-(A/c)')).toBe(`receipt | Cr Harish R 20000 | Dr ${HDFC} 20000`);
    expect(await image(await shot('7,500', null, from('Kavya Mohan')), 'Received: New client Kavya Mohan Saibaba Colony wardrobe advance +7,500/-(A/c)')).toBe(`receipt | Cr Kavya Mohan 7500 | Dr ${HDFC} 7500`);
  });
});

describe('an expense paid to a supplier whose bill is in Books already', () => {
  it('clears what is owed; only the rest is a new expense, and a later month with no bill is all expense', async () => {
    await newClient('Owed Rent Traders');
    const { c } = await sendImage(writeMockPng(billRaw({ merchant_name: 'Lake Estates', buyer_name: 'Owed Rent Traders', merchant_gstin: null, bill_no: 'LE/7', bill_date: '01/10/2026', total_amount: '9,000.00', totals_seen: ['9,000.00'], pay_mode_printed: null }), { seed: seed++ }), 'office rent bill');
    await sync();
    expect(await voucherOfCapture(c.id)).toMatch(/Cr Lake Estates 9000/);
    expect(await text('paid office rent 4000 to Lake Estates hdfc')).toBe(`payment | Cr ${HDFC} 4000 | Dr Lake Estates 4000`);
    expect(await text('paid office rent 6000 to Lake Estates hdfc')).toBe(`payment | Cr ${HDFC} 6000 | Dr Lake Estates 5000 | Dr Rent 1000`);
    expect(await text('paid office rent 7000 to Lake Estates hdfc')).toBe(`payment | Cr ${HDFC} 7000 | Dr Rent 7000`);
  });
});

describe('a move between the client\'s own current and savings accounts', () => {
  const SBI = 'SBI XX1111', CUR = 'HDFC Bank XX4321';
  const add = (v: Partial<typeof bankAccounts.$inferInsert>[]) => withFirm(firmId, (tx) => tx.insert(bankAccounts).values(v.map((x) => ({ firmId, clientId: g.clientId, kind: 'bank' as const, bankName: 'SBI', ...x }))));
  const nick = (n: string | null) => withFirm(firmId, (tx) => tx.update(bankAccounts).set({ nickname: n }).where(and(eq(bankAccounts.clientId, g.clientId), eq(bankAccounts.last4, '4321'))));
  const ledgers = async () => {
    const [co] = await withFirm(firmId, (tx) => tx.select().from(deCompanies).where(and(eq(deCompanies.clientId, g.clientId), isNull(deCompanies.deletedAt))));
    return (await withFirm(firmId, (tx) => tx.select({ n: deLedgers.name }).from(deLedgers).where(eq(deLedgers.tallyCompanyId, co!.id)))).map((l) => l.n);
  };
  beforeAll(async () => {
    await newClient('Own Accounts Traders');
    await add([{ accountMasked: 'XX1111', last4: '1111' }]);
    // Both accounts are in Books already when their kind is recorded: their ledgers stay the ones they have.
    await text('transferred 111 from HDFC to SBI');
    await nick('Current');
    await withFirm(firmId, (tx) => tx.update(bankAccounts).set({ nickname: 'Savings' }).where(and(eq(bankAccounts.clientId, g.clientId), eq(bankAccounts.last4, '1111'))));
  });

  it.each([
    ['Transferred 2001 from savings account to current account', `contra | Cr ${SBI} 2001 | Dr ${CUR} 2001`],
    ['Transferred 5002 from current account to savings account', `contra | Cr ${CUR} 5002 | Dr ${SBI} 5002`],
    ['Deposited 2003 cash in my current bank', `contra | Cr Cash 2003 | Dr ${CUR} 2003`],
    ['Moved 10004 from SBI savings account to HDFC current account', `contra | Cr ${SBI} 10004 | Dr ${CUR} 10004`],
    ['withdrew 2005 cash from my current account', `contra | Cr ${CUR} 2005 | Dr Cash 2005`],
    ['trasnferred 2006 to current account from savings account', `contra | Cr ${SBI} 2006 | Dr ${CUR} 2006`],
    ['savings to current account 2007', `contra | Cr ${SBI} 2007 | Dr ${CUR} 2007`],
    ['transferred 2008 from HDFC to SBI', `contra | Cr ${CUR} 2008 | Dr ${SBI} 2008`], // as before
  ])('%s', async (m, want) => expect(await text(m)).toBe(want));

  it.each([
    'I sent 2011 to my current bank',
    'Transferred 3012 from my bank account to another own bank account',
    'Moved 10013 from SBI current account to HDFC savings account', // the client's SBI is savings, its HDFC current
    'transferred 2014 to savings account',
    'transferred 2015 from ICICI current account to SBI savings account', // no such account of this client
  ])('%s: held, not guessed', async (m) => {
    const n = (await activeVouchers()).length;
    expect(await text(m)).toMatch(/held: .*BANK_UNCLEAR/);
    expect((await activeVouchers()).length).toBe(n);
    expect((await entries()).find((t) => t.narration === m)?.partyName ?? null).toBeNull();
  });

  it('a customer paying in is a receipt, someone paid out of it a payment', async () => {
    expect(await text('Kumar sent 4021 to our current account')).toMatch(/^receipt \| .*Kumar 4021/);
    expect(await text('received 4022 from Arun in our current account')).toMatch(/^receipt \| .*Arun 4022/);
    expect(await text('paid 4023 to Ravi for rent from current account')).toMatch(/^payment \| .*Dr Rent 4023/);
    expect(await text('paid 4024 salary to Ravi savings account')).toMatch(/^payment \| .*Dr Salary 4024/);
  });

  it('posts each once, and makes no second bank ledger, party ledger, income or expense of it', async () => {
    const n = (await activeVouchers()).length;
    await sync();
    expect((await activeVouchers()).length).toBe(n);
    const names = await ledgers();
    expect(names.filter((x) => /hdfc/i.test(x))).toEqual([CUR]);
    expect(names.filter((x) => /sbi/i.test(x))).toEqual([SBI]);
    expect(names.filter((x) => /\b(current|savings?|own|my|transferred|moved)\b/i.test(x))).toEqual([]);
  });

  it('SBI current to HDFC savings, with those two accounts; and a kind nobody has recorded', async () => {
    await newClient('Own Accounts Two');
    await nick('Savings');
    await add([{ accountMasked: 'XX1111', last4: '1111', nickname: 'Current' }]);
    expect(await text('Moved 10000 from SBI current account to HDFC savings account')).toBe('contra | Cr Current 10000 | Dr Savings 10000'); // new to Books: named as the account is
    await newClient('Own Accounts Three');
    expect(await text('Deposited 2000 cash in my current bank')).toMatch(/BANK_UNCLEAR/);
    await add([{ accountMasked: 'XX1111', last4: '1111', nickname: 'Current' }, { bankName: 'ICICI Bank', accountMasked: 'XX2222', last4: '2222', nickname: 'Current' }]);
    expect(await text('Deposited 2100 cash in my current account')).toMatch(/BANK_UNCLEAR/);
  });

  it('several accounts at one bank: told apart by last 4 digits or by what the client calls them; never guessed', async () => {
    await newClient('Own Accounts Many');
    const canara = { bankName: 'Canara Bank', accountType: 'savings' as const };
    await add([
      { ...canara, accountMasked: 'XX1234', last4: '1234', calledAs: 'Shop' },
      { ...canara, accountMasked: 'XX5678', last4: '5678', calledAs: 'Home account' },
      { ...canara, accountMasked: 'XX9012', last4: '9012' },
    ]);
    const A = 'Canara Bank XX1234', B = 'Canara Bank XX5678';
    expect(await text('sent 10001 from canara 1234 to canara 5678')).toBe(`contra | Cr ${A} 10001 | Dr ${B} 10001`);
    expect(await text('sent 10002 from shop account to home account')).toBe(`contra | Cr ${A} 10002 | Dr ${B} 10002`);
    expect(await text('transferred 10003 from a/c 5678 to a/c 1234')).toBe(`contra | Cr ${B} 10003 | Dr ${A} 10003`);
    expect(await text('withdrew 2104 cash from canara 5678')).toBe(`contra | Cr ${B} 2104 | Dr Cash 2104`);
    expect(await text('deposited 2105 cash in shop account')).toBe(`contra | Cr Cash 2105 | Dr ${A} 2105`);
    expect(await text('withdrew 2106 cash from shop account for site expenses')).toBe(`contra | Cr ${A} 2106 | Dr Cash 2106`);
    const n = (await activeVouchers()).length;
    expect(await text('sent 10006 from canara savings account to hdfc current account')).toMatch(/BANK_UNCLEAR/); // three Canara savings
    expect(await text('sent 10007 from canara 1234 to canara 1234')).toMatch(/BANK_UNCLEAR/);
    expect((await activeVouchers()).length).toBe(n);
    // An amount that happens to be an account's digits is still the amount.
    expect(await text('paid 1234 for diesel cash')).toBe('payment | Cr Cash 1234 | Dr Fuel 1234');
    expect((await ledgers()).filter((x) => /canara|shop|home/i.test(x)).sort()).toEqual([A, B]);
  });

  it('a held move approved without choosing the accounts posts nothing', async () => {
    const { c } = await sendText('Moved 10020 from SBI current account to SBI savings account');
    const t = (await entryOf(c.id))!;
    expect(t.reviewState).toBe('needs_review');
    const { c: c2 } = await sendText('transferred 10021 from my bank account to another own bank account');
    const t2 = (await entryOf(c2.id))!;
    await withFirm(firmId, (tx) => tx.update(transactions).set({ reviewState: 'approved' }).where(inArray(transactions.id, [t.id, t2.id])));
    await sync();
    expect(await voucher(t.id)).toBeNull();
    expect(await voucher(t2.id)).toBeNull();
  });
});

describe('a purchase text that names only the bank', () => {
  const said = async (body: string) => {
    const { c } = await sendText(body);
    const e = await entryOf(c.id);
    await sync();
    return voucher(e!.id);
  };
  it('"hdfc" at the end: paid from HDFC, nothing owed; "on credit" or no bank: owed to the supplier', async () => {
    await newClient('Lotus Interiors');
    expect(await said('200 purchased from ananth traders hdfc')).toBe(`purchase | Cr ${HDFC} 200 | Dr Purchases 200`);
    expect(await said('300 purchased from ananth traders')).toBe('purchase | Cr Ananth Traders 300 | Dr Purchases 300');
    expect(await said('400 purchased from ananth traders on credit hdfc')).toBe('purchase | Cr Ananth Traders 400 | Dr Purchases 400');
  });
});
