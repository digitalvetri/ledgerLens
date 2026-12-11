/**
 * WhatsApp input → caption → extraction → matching → duplicates → Ledger → Books (real Postgres + RLS, Redis, S3;
 * mock AI readers). Every case checks the database result (the Ledger entry, its date, party, narration, review
 * state) and, where it should post, the Books voucher — extraction alone is never the test.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import JSZip from 'jszip';
import { MockExtractor, writeMockPng } from '@ledgerlens/core';
import { goodRaw } from '@ledgerlens/core/testutil';
import { and, captures, closeAppDb, deCapturePostings, deLedgers, deVoucherEntries, deVouchers, entryProofs, eq, inArray, transactions, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { queue } from '@ledgerlens/server';
import { ingestMedia } from './processors/ingest';
import { processExtract } from './processors/extract';
import { applyTextEdit, parseTextCapture } from './processors/parse-text';
import { booksSync } from './processors/books-sync';
import { requeueStuckCaptures } from './processors/cron';

const CLIENT = 'Sowndarya Vadavalli CVS';
const MSG_TS = new Date('2026-10-12T06:30:00Z'); // the WhatsApp message: 12 Oct
const primary = new MockExtractor({ modelName: 'claude-haiku-5-5' });
const fallback = new MockExtractor({ modelName: 'claude-sonnet-5-5' });
const deps = { primary, fallback };

let firmId = '';
let g: Awaited<ReturnType<typeof makeGroup>>;
beforeAll(async () => {
  ({ firmId } = await makeFirm());
  g = await makeGroup(firmId, { clientName: CLIENT });
});
afterAll(() => closeAppDb());

let seed = 900;
/** A bank / UPI screenshot: the client paid `payee` (10 Oct unless given). */
const shot = (amount: string, utr: string | null, payee: string, over: Parameters<typeof goodRaw>[0] = {}) =>
  writeMockPng(
    goodRaw({
      amount, utr, txn_datetime: '10 Oct 2026, 10:41 am', remarks: null,
      payer: { name: CLIENT, vpa: 'cvs@okhdfc', account_masked: 'XXXX4321', bank: 'HDFC Bank' },
      payee: { name: payee, vpa: null, account_masked: null, bank: 'Axis Bank' },
      ...over,
    }),
    { seed: seed++ },
  );

async function sendImage(file: Buffer, caption: string | null, messageTs = MSG_TS) {
  const [c] = await withFirm(firmId, (tx) =>
    tx.insert(captures).values({
      firmId, clientId: g.clientId, clientGroupId: g.groupId, waMessageId: `WF${randomUUID().slice(0, 12)}`, senderName: 'Owner', messageTs,
      rawMessage: { key: { id: 'x' } }, status: 'received', caption, kind: 'image', mime: 'image/png',
    }).returning(),
  );
  await ingestMedia(firmId, c!.id, { download: async () => ({ base64: file.toString('base64'), mimetype: 'image/png' }) });
  const out = await processExtract(firmId, c!.id, deps);
  return { c: c!, out };
}
async function sendText(body: string, messageTs = MSG_TS) {
  const [c] = await withFirm(firmId, (tx) =>
    tx.insert(captures).values({ firmId, clientId: g.clientId, clientGroupId: g.groupId, waMessageId: `WT${randomUUID().slice(0, 12)}`, messageTs, kind: 'text', textBody: body, status: 'queued' }).returning(),
  );
  return { c: c!, out: await parseTextCapture(firmId, c!.id) };
}
const entry = async (id: string) => (await withFirm(firmId, (tx) => tx.select().from(transactions).where(eq(transactions.id, id))))[0]!;
const entryOfCapture = async (captureId: string) => (await withFirm(firmId, (tx) => tx.select().from(transactions).where(eq(transactions.captureId, captureId))))[0];
const proofsOf = async (id: string) => withFirm(firmId, (tx) => tx.select().from(entryProofs).where(eq(entryProofs.transactionId, id)));
const sync = () => booksSync(firmId, g.clientId);
async function voucherOf(transactionId: string): Promise<{ lines: string[]; date: string } | null> {
  return withFirm(firmId, async (tx) => {
    const [p] = await tx.select().from(deCapturePostings).where(eq(deCapturePostings.transactionId, transactionId));
    if (!p?.voucherId || p.status !== 'posted') return null;
    const [v] = await tx.select().from(deVouchers).where(eq(deVouchers.id, p.voucherId));
    if (v?.status !== 'active') return null;
    const lines = await tx
      .select({ name: deLedgers.name, type: deVoucherEntries.entryType, amount: deVoucherEntries.amountPaise })
      .from(deVoucherEntries).innerJoin(deLedgers, eq(deLedgers.id, deVoucherEntries.ledgerId))
      .where(eq(deVoucherEntries.voucherId, p.voucherId)).orderBy(deVoucherEntries.position);
    return { lines: lines.map((l) => `${l.type === 'dr' ? 'Dr' : 'Cr'} ${l.name} ${(Number(l.amount) / 100).toFixed(2)}`), date: String(v.date) };
  });
}
const activeVouchers = async (ids: string[]) =>
  withFirm(firmId, async (tx) => {
    const vs = (await tx.select({ v: deCapturePostings.voucherId }).from(deCapturePostings).where(inArray(deCapturePostings.transactionId, ids))).map((p) => p.v).filter((v): v is string => !!v);
    return vs.length ? (await tx.select().from(deVouchers).where(and(inArray(deVouchers.id, vs), eq(deVouchers.status, 'active')))).length : 0;
  });
const istDay = (d: Date | null) => (d ? new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 10) : null);

describe('WhatsApp → Ledger, end to end', () => {
  it('(1)(2)(17) informal caption + screenshot: advance to the person, screenshot date (not upload date), posted to Books', async () => {
    const { c, out } = await sendImage(shot('₹5,000.00', '428800000001', 'SHANMUGAM K'), 'Expenses Client Sowndarya Vadavalli CVS advance to plumber Shanmugam 5000rs');
    expect(out).toMatchObject({ status: 'extracted', reviewState: 'auto_approved' });
    const t = (await entryOfCapture(c.id))!;
    // Caption first: the person is the caption's (Shanmugam); the bank's own name stays as the evidence.
    expect(t).toMatchObject({ amountPaise: 500_000, direction: 'outflow', partyName: 'Shanmugam', payeeName: 'SHANMUGAM K', utr: '428800000001', reviewState: 'auto_approved' });
    expect(t.narration).toContain('advance to plumber Shanmugam');
    expect(istDay(t.txnAt)).toBe('2026-10-10'); // the screenshot's date, not the 12 Oct message
    expect((t.extractionRaw as { caption?: { purpose?: string } }).caption?.purpose).toBe('advance');
    await sync();
    const v = (await voucherOf(t.id))!;
    // An advance stays on the person's account (never an expense head), paid from the bank.
    expect(v.lines).toContain('Dr Shanmugam 5000.00');
    expect(v.lines.some((l) => l.startsWith('Cr ') && /bank/i.test(l) && l.endsWith('5000.00'))).toBe(true);
    expect(v.lines.some((l) => /expense/i.test(l))).toBe(false);
    expect(v.date.slice(0, 10)).toBe('2026-10-10');
  });

  it('(3) Tamil-English caption on a screenshot: understood and posted', async () => {
    const { c } = await sendImage(shot('₹2,750.00', '428800000002', 'MURUGESAN'), 'Murugesan ku advance kuduthom 2750');
    const t = (await entryOfCapture(c.id))!;
    expect(t.reviewState).toBe('auto_approved');
    const [row] = await withFirm(firmId, (tx) => tx.select().from(captures).where(eq(captures.id, c.id)));
    expect(row!.captionIntent).toMatchObject({ party: 'Murugesan', direction: 'out', advance: true });
    await sync();
    expect((await voucherOf(t.id))!.lines).toContain('Dr Murugesan 2750.00');
  });

  it('(4) screenshot without a caption → Ledger entry and voucher', async () => {
    const { c } = await sendImage(shot('₹1,180.00', '428800000003', 'Kovai Hardware'), null);
    const t = (await entryOfCapture(c.id))!;
    expect(t.reviewState).toBe('auto_approved');
    await sync();
    expect(await voucherOf(t.id)).not.toBeNull();
  });

  it('(5) a typed payment message alone → Ledger entry, posted', async () => {
    const { out } = await sendText('electricity bill paid 4500 gpay');
    expect(out).toMatchObject({ status: 'entry', action: 'new', reviewState: 'auto_approved' });
    await sync();
    expect((await voucherOf((out as { transactionId: string }).transactionId))!.lines).toContain('Dr Electricity 4500.00');
  });

  it('a payment message with no amount is kept as an entry waiting for the amount (never hidden, never posted)', async () => {
    const { c, out } = await sendText('office rent paid through bank');
    expect(out).toMatchObject({ status: 'entry', reviewState: 'needs_review', flags: ['AMOUNT_MISSING'] });
    const t = (await entryOfCapture(c.id))!;
    expect(t).toMatchObject({ amountPaise: null, reviewState: 'needs_review' });
    await sync();
    expect(await voucherOf(t.id)).toBeNull();
  });

  it('(6)(18) message first, proof two days later: the screenshot becomes the proof of the same entry — one entry, one voucher', async () => {
    const msg = await sendText('paid 6200 to plumber Selvaraj', new Date('2026-10-08T05:00:00Z'));
    const textId = (msg.out as { transactionId: string }).transactionId;
    const proof = await sendImage(shot('₹6,200.00', '428800000004', 'SELVARAJ P', { txn_datetime: '8 Oct 2026, 09:12 am' }), null, new Date('2026-10-10T12:00:00Z'));
    expect(proof.out).toMatchObject({ status: 'extracted', reviewState: 'merged', transactionId: textId });
    // No second entry: the one entry now has the screenshot as its primary proof.
    expect((await entryOfCapture(proof.c.id))!.id).toBe(textId);
    expect((await withFirm(firmId, (tx) => tx.select().from(transactions).where(and(eq(transactions.clientId, g.clientId), eq(transactions.utr, '428800000004'))))).length).toBe(1);
    const t = await entry(textId);
    // The screenshot adds the facts; the message's own words (person, narration) stand.
    expect(t).toMatchObject({ source: 'screenshot', utr: '428800000004', amountPaise: 620_000, partyName: 'Selvaraj', payeeName: 'SELVARAJ P', narration: 'paid 6200 to plumber Selvaraj' });
    expect((await proofsOf(textId)).length).toBe(2);
    await sync();
    expect(await activeVouchers([textId])).toBe(1);
  });

  it('(7) proof first, explanatory message later: the message is attached to the same entry', async () => {
    const proof = await sendImage(shot('₹7,300.00', '428800000005', 'ANBU ELECTRICALS', { txn_datetime: '9 Oct 2026, 04:00 pm' }), null);
    const t = (await entryOfCapture(proof.c.id))!;
    const msg = await sendText('7300 paid to Anbu Electricals for wiring', new Date('2026-10-09T13:00:00Z'));
    expect(msg.out).toMatchObject({ status: 'entry', action: 'attach', transactionId: t.id });
    expect((await proofsOf(t.id)).length).toBe(2);
  });

  it('(23) a message and a proof with only the amount and day in common are not linked — held, and two entries kept', async () => {
    const msg = await sendText('staff salary advance 3300', new Date('2026-10-10T06:00:00Z'));
    const proof = await sendImage(shot('₹3,300.00', null, 'Unknown', { payee: { name: null, vpa: null, account_masked: null, bank: null } }), null);
    const t = (await entryOfCapture(proof.c.id))!;
    expect(t).toBeDefined();
    expect(t.id).not.toBe((msg.out as { transactionId: string }).transactionId);
    expect(t.reviewState).toBe('needs_review');
    expect(t.validationFlags).toContain('POSSIBLE_SAME_PAYMENT');
  });

  it('(10) the exact same image sent again → Duplicates, original kept, no second voucher', async () => {
    const file = shot('₹8,800.00', '428800000006', 'Ravi Kumar');
    const a = await sendImage(file, 'rent paid to Ravi');
    const b = await sendImage(file, 'rent paid to Ravi');
    const ta = (await entryOfCapture(a.c.id))!, tb = (await entryOfCapture(b.c.id))!;
    expect(tb).toMatchObject({ reviewState: 'duplicate', duplicateOf: ta.id });
    expect((await entry(ta.id)).reviewState).toBe('auto_approved');
    await sync();
    expect(await activeVouchers([ta.id, tb.id])).toBe(1);
  });

  it('(11) the same payment sent as a different screenshot (same UTR) → duplicate', async () => {
    const a = await sendImage(shot('₹9,100.00', '428800000007', 'Ravi Kumar'), null);
    const b = await sendImage(shot('₹9,100.00', '428800000007', 'Ravi Kumar', { provider: 'gpay' }), null);
    const tb = (await entryOfCapture(b.c.id))!;
    expect(tb.reviewState).toBe('duplicate');
    expect(tb.duplicateOf).toBe((await entryOfCapture(a.c.id))!.id);
  });

  it('(12)(13) two legitimate payments of the same amount (different UTRs and times) → two entries, two vouchers', async () => {
    const a = await sendImage(shot('₹1,500.00', '428800000008', 'Ravi Kumar', { txn_datetime: '10 Oct 2026, 09:00 am' }), 'rent paid to Ravi');
    const b = await sendImage(shot('₹1,500.00', '428800000009', 'Ravi Kumar', { txn_datetime: '10 Oct 2026, 06:00 pm' }), 'rent paid to Ravi');
    const ta = (await entryOfCapture(a.c.id))!, tb = (await entryOfCapture(b.c.id))!;
    expect([ta.reviewState, tb.reviewState]).toEqual(['auto_approved', 'auto_approved']);
    await sync();
    expect(await activeVouchers([ta.id, tb.id])).toBe(2);
  });

  it('(16) a pending / failed payment screenshot is never posted as paid', async () => {
    const { c } = await sendImage(shot('₹2,000.00', '428800000010', 'Ravi Kumar', { txn_status: 'pending' }), null);
    const t = (await entryOfCapture(c.id))!;
    expect(t.reviewState).toBe('needs_review');
    expect(t.validationFlags).toContain('STATUS_NOT_SUCCESS');
    await sync();
    expect(await voucherOf(t.id)).toBeNull();
  });

  it('(14) no UTR and no printed date: kept, held — the date is never invented from the message', async () => {
    const { c } = await sendImage(shot('₹2,100.00', null, 'Ravi Kumar', { txn_datetime: null }), null);
    const t = (await entryOfCapture(c.id))!;
    expect(t.reviewState).toBe('needs_review');
    expect(t.validationFlags).toEqual(expect.arrayContaining(['DATE_MISSING', 'UTR_MISSING']));
  });

  it('(22) caption and image disagree on the amount → held for clarification, not posted', async () => {
    const { c } = await sendImage(shot('₹4,000.00', '428800000011', 'SHANMUGAM K'), 'advance to Shanmugam 5000');
    const t = (await entryOfCapture(c.id))!;
    expect(t.validationFlags).toContain('CAPTION_AMOUNT_MISMATCH');
    await sync();
    expect(await voucherOf(t.id)).toBeNull();
  });
});

describe('every WhatsApp input gets a traceable outcome', () => {
  it('a ZIP: readable files are taken in; unreadable ones are kept as failed captures with the reason', async () => {
    const zip = new JSZip();
    zip.file('bill.png', shot('₹100.00', '428800000012', 'Ravi Kumar'));
    zip.file('notes.docx', Buffer.from('not readable here'));
    const buf = await zip.generateAsync({ type: 'nodebuffer' });
    const [c] = await withFirm(firmId, (tx) =>
      tx.insert(captures).values({
        firmId, clientId: g.clientId, clientGroupId: g.groupId, waMessageId: `WZ${randomUUID().slice(0, 12)}`, messageTs: MSG_TS,
        rawMessage: { key: { id: 'z' } }, status: 'received', kind: 'document', mime: 'application/zip', documentMime: 'application/zip', documentName: 'pack.zip',
      }).returning(),
    );
    const out = await ingestMedia(firmId, c!.id, { download: async () => ({ base64: buf.toString('base64'), mimetype: 'application/zip' }) });
    expect(out).toMatchObject({ unpacked: 1, skipped: 1 });
    const kids = await withFirm(firmId, (tx) => tx.select().from(captures).where(eq(captures.firmId, firmId)));
    const docx = kids.find((k) => k.documentName === 'notes.docx')!;
    expect(docx).toMatchObject({ status: 'failed' });
    expect(docx.error).toMatch(/\.docx.*cannot be read/);
    expect((await withFirm(firmId, (tx) => tx.select().from(captures).where(eq(captures.id, c!.id))))[0]!.error).toMatch(/1 file\(s\) in the ZIP were not read/);
  });

  it('a capture whose job was lost is queued again by the sweep (recent only; an old one is left alone)', async () => {
    const old = new Date(Date.now() - 20 * 60_000);
    const [lost] = await withFirm(firmId, (tx) =>
      tx.insert(captures).values({
        firmId, clientId: g.clientId, clientGroupId: g.groupId, waMessageId: `WS${randomUUID().slice(0, 12)}`, messageTs: old,
        rawMessage: { key: { id: 's' } }, status: 'received', kind: 'image', mime: 'image/png', createdAt: old, updatedAt: old,
      }).returning(),
    );
    const ancient = new Date(Date.now() - 5 * 86_400_000);
    const [left] = await withFirm(firmId, (tx) =>
      tx.insert(captures).values({
        firmId, clientId: g.clientId, clientGroupId: g.groupId, waMessageId: `WS${randomUUID().slice(0, 12)}`, messageTs: ancient,
        rawMessage: { key: { id: 's' } }, status: 'received', kind: 'image', mime: 'image/png', createdAt: ancient, updatedAt: ancient,
      }).returning(),
    );
    const now = new Date();
    await requeueStuckCaptures(now);
    const stamp = Math.floor(now.getTime() / 600_000);
    expect(await queue('ingest-media').getJob(`ingest-${lost!.id}-sweep-${stamp}`)).toBeTruthy();
    expect(await queue('ingest-media').getJob(`ingest-${left!.id}-sweep-${stamp}`)).toBeFalsy();
    await queue('ingest-media').remove(`ingest-${lost!.id}-sweep-${stamp}`);
  });
});

describe('accounting treatment (audit)', () => {
  it.each([
    ['rent paid 1001 gpay', 'Dr Rent 1001.00'],
    ['eb bill paid 1002 gpay', 'Dr Electricity 1002.00'],
    ['petrol 1003 paid gpay', 'Dr Fuel 1003.00'],
    ['salary paid 1004 gpay', 'Dr Salary 1004.00'],
    ['ac repair paid 1005 gpay', 'Dr Repairs & Maintenance 1005.00'],
    ['tea snacks paid 1006 gpay', 'Dr Staff Welfare 1006.00'],
    ['taxi paid 1007 gpay', 'Dr Travelling Expenses 1007.00'],
    ['sales 1008 received gpay', 'Cr Sales 1008.00'],
  ])('head: "%s" → %s', async (msg, line) => {
    const { out } = await sendText(msg);
    expect(out).toMatchObject({ status: 'entry', reviewState: 'auto_approved' });
    await sync();
    expect((await voucherOf((out as { transactionId: string }).transactionId))!.lines).toContain(line);
  });

  it('Purchases: a payment message is never booked as a purchase expense (the purchase bill books it; the payment settles the supplier)', async () => {
    const { out } = await sendText('purchase paid 1009 gpay to Kovai Steels');
    await sync();
    const v = (await voucherOf((out as { transactionId: string }).transactionId))!;
    expect(v.lines.some((l) => l.startsWith('Dr Purchases'))).toBe(false);
  });

  it('advance vs expense to the same person: the advance stays on his account; a repair is an expense; the balance paid later settles the same account', async () => {
    const adv = await sendImage(shot('₹5,000.00', '428800000101', 'KANNAN R', { txn_datetime: '3 Oct 2026, 10:00 am' }), 'advance to electrician Kannan 5000');
    const exp = await sendImage(shot('₹1,200.00', '428800000102', 'KANNAN R', { txn_datetime: '4 Oct 2026, 10:00 am' }), 'fan repair paid to Kannan 1200');
    const bal = await sendText('paid balance 3000 to Kannan gpay', new Date('2026-10-06T05:00:00Z'));
    await sync();
    const va = (await voucherOf((await entryOfCapture(adv.c.id))!.id))!.lines;
    const ve = (await voucherOf((await entryOfCapture(exp.c.id))!.id))!.lines;
    const vb = (await voucherOf((bal.out as { transactionId: string }).transactionId))!.lines;
    expect(va).toContain('Dr Kannan 5000.00');
    expect(va.some((l) => /expense|repair/i.test(l))).toBe(false);
    expect(ve).toContain('Dr Repairs & Maintenance 1200.00');
    expect(vb).toContain('Dr Kannan 3000.00'); // the same party ledger as the advance — one account
  });
});

describe('existing Books data is not changed by the new rules (audit)', () => {
  it('a payment already posted stays as posted when an advance to the same person arrives later (no re-post)', async () => {
    const pay = await sendText('paid 2222 to Mani gpay', new Date('2026-10-02T05:00:00Z'));
    const payId = (pay.out as { transactionId: string }).transactionId;
    await sync();
    const before = (await voucherOf(payId))!;
    await sendImage(shot('₹4,000.00', '428800000501', 'MANI K', { txn_datetime: '5 Oct 2026, 10:00 am' }), 'advance to Mani 4000');
    const r = await sync();
    expect(r).toMatchObject({ cancelled: 0 });
    expect(await voucherOf(payId)).toEqual(before);
  });
});

describe('screenshot evidence (audit)', () => {
  it('every readable field is kept on the entry: UTR, UPI id, both sides (name, UPI id, account, bank), date and time, amount, status, app, mode', async () => {
    const { c } = await sendImage(
      shot('₹12,345.50', '428800000201', 'VELMURUGAN S', {
        provider: 'bank_app', upi_txn_id: 'T2610101041ABC', txn_datetime: '10 Oct 2026, 10:41 am', remarks: 'site work',
        payer: { name: CLIENT, vpa: null, account_masked: 'XXXX4321', bank: 'HDFC Bank' },
        payee: { name: 'VELMURUGAN S', vpa: null, account_masked: 'XXXX9876', bank: 'Indian Bank' },
      }),
      'paid to Velmurugan for site work',
    );
    const t = (await entryOfCapture(c.id))!;
    expect(t).toMatchObject({
      amountPaise: 1_234_550, utr: '428800000201', upiTxnId: 'T2610101041ABC', provider: 'bank_app', txnStatus: 'success', payMode: 'bank_transfer',
      payerName: CLIENT, payerAccountMasked: 'XXXX4321', payerBank: 'HDFC Bank',
      payeeName: 'VELMURUGAN S', payeeAccountMasked: 'XXXX9876', payeeBank: 'Indian Bank',
      remarks: 'site work', partyName: 'Velmurugan', narration: 'paid to Velmurugan for site work',
    });
    expect(new Date(t.txnAt!.getTime() + 330 * 60_000).toISOString().slice(0, 16)).toBe('2026-10-10T10:41'); // date and time, IST
  });
});

describe('Ledger → Books: posting failure, retry, idempotency (audit)', () => {
  it('a posting that fails is recorded with its reason, the entry stays in the Ledger, the retry posts it once, and further runs post nothing', async () => {
    // Computed path, like books-sync.ts: the worker's stricter compiler does not re-check the ported Books code.
    const BOOKS_SERVICE = '@ledgerlens/modules/data-entry/server/services/BookkeepingDataService';
    const svc = (await import(BOOKS_SERVICE)) as { BookkeepingDataService: { commitImport: (...a: unknown[]) => Promise<unknown> } };
    await sync(); // settle anything earlier tests left unposted
    const { c } = await sendImage(shot('₹3,456.00', '428800000301', 'Ravi Kumar'), 'rent paid to Ravi');
    const t = (await entryOfCapture(c.id))!;
    const spy = vi.spyOn(svc.BookkeepingDataService, 'commitImport').mockRejectedValue(new Error('Books is not reachable'));
    const failed = await sync();
    spy.mockRestore();
    expect(failed).toMatchObject({ failed: 1 });
    const [p] = await withFirm(firmId, (tx) => tx.select().from(deCapturePostings).where(eq(deCapturePostings.transactionId, t.id)));
    expect(p).toMatchObject({ status: 'failed', error: 'Books is not reachable', voucherId: null });
    expect((await entry(t.id)).reviewState).toBe('auto_approved'); // still in the Ledger, nothing lost
    expect(await voucherOf(t.id)).toBeNull();

    const retried = await sync();
    expect(retried).toMatchObject({ posted: 1, failed: 0 });
    expect((await voucherOf(t.id))!.lines).toContain('Dr Rent 3456.00');

    const again = await sync();
    expect(again).toMatchObject({ posted: 0, linked: 0, failed: 0, cancelled: 0 });
    expect(await activeVouchers([t.id])).toBe(1);
  });

  it('two Books runs at the same moment post the entry once', async () => {
    const { c } = await sendImage(shot('₹3,789.00', '428800000302', 'Ravi Kumar'), 'rent paid to Ravi');
    const t = (await entryOfCapture(c.id))!;
    await Promise.all([sync(), sync(), sync()]);
    await sync();
    expect(await activeVouchers([t.id])).toBe(1);
  });
});

describe('no message lost or doubled under retries and concurrency (audit)', () => {
  const newImageCapture = async () =>
    (await withFirm(firmId, (tx) =>
      tx.insert(captures).values({
        firmId, clientId: g.clientId, clientGroupId: g.groupId, waMessageId: `WC${randomUUID().slice(0, 12)}`, messageTs: MSG_TS,
        rawMessage: { key: { id: 'c' } }, status: 'received', kind: 'image', mime: 'image/png',
      }).returning()))[0]!;

  it('the same capture ingested and extracted by two jobs at once → one stored file, one entry', async () => {
    const file = shot('₹4,321.00', '428800000401', 'Ravi Kumar');
    const c = await newImageCapture();
    const dl = { download: async () => ({ base64: file.toString('base64'), mimetype: 'image/png' }) };
    await Promise.all([ingestMedia(firmId, c.id, dl), ingestMedia(firmId, c.id, dl)]);
    const outs = await Promise.all([processExtract(firmId, c.id, deps), processExtract(firmId, c.id, deps)]);
    expect(outs.filter((o) => o.status === 'extracted')).toHaveLength(1);
    expect(outs.filter((o) => o.status === 'skipped')).toHaveLength(1);
    expect((await withFirm(firmId, (tx) => tx.select().from(transactions).where(eq(transactions.captureId, c.id)))).length).toBe(1);
    // A later retry of the finished job changes nothing.
    expect(await processExtract(firmId, c.id, deps)).toMatchObject({ status: 'skipped' });
  });

  it('two different messages with the same payment (same UTR) at the same moment → one entry, one duplicate', async () => {
    const [a, b] = [await newImageCapture(), await newImageCapture()];
    const fa = shot('₹4,555.00', '428800000402', 'Ravi Kumar'), fb = shot('₹4,555.00', '428800000402', 'Ravi Kumar', { provider: 'gpay' });
    await ingestMedia(firmId, a.id, { download: async () => ({ base64: fa.toString('base64'), mimetype: 'image/png' }) });
    await ingestMedia(firmId, b.id, { download: async () => ({ base64: fb.toString('base64'), mimetype: 'image/png' }) });
    await Promise.all([processExtract(firmId, a.id, deps), processExtract(firmId, b.id, deps)]);
    const states = (await withFirm(firmId, (tx) => tx.select().from(transactions).where(inArray(transactions.captureId, [a.id, b.id])))).map((t) => t.reviewState).sort();
    expect(states).toEqual(['auto_approved', 'duplicate']);
  });

  it('a typed message processed twice at once → one entry', async () => {
    const [c] = await withFirm(firmId, (tx) =>
      tx.insert(captures).values({ firmId, clientId: g.clientId, clientGroupId: g.groupId, waMessageId: `WT${randomUUID().slice(0, 12)}`, messageTs: MSG_TS, kind: 'text', textBody: 'paid 2468 to Ravi gpay', status: 'queued' }).returning(),
    );
    const outs = await Promise.all([parseTextCapture(firmId, c!.id), parseTextCapture(firmId, c!.id)]);
    expect(outs.filter((o) => o.status === 'entry')).toHaveLength(1);
    expect((await withFirm(firmId, (tx) => tx.select().from(transactions).where(eq(transactions.captureId, c!.id)))).length).toBe(1);
  });

  it('a failed read keeps the capture for its retry (never lost); the retry then makes the entry once', async () => {
    const file = shot('₹1,357.00', '428800000403', 'Ravi Kumar');
    const c = await newImageCapture();
    await ingestMedia(firmId, c.id, { download: async () => ({ base64: file.toString('base64'), mimetype: 'image/png' }) });
    class Flaky extends MockExtractor { override async extract(): Promise<never> { throw new Error('network'); } }
    await expect(processExtract(firmId, c.id, { primary: new Flaky({ modelName: 'claude-haiku-5-5' }), fallback })).rejects.toThrow('network');
    const [row] = await withFirm(firmId, (tx) => tx.select().from(captures).where(eq(captures.id, c.id)));
    expect(row).toMatchObject({ status: 'queued' });
    await processExtract(firmId, c.id, deps);
    expect((await withFirm(firmId, (tx) => tx.select().from(transactions).where(eq(transactions.captureId, c.id)))).length).toBe(1);
  });
});

describe('a typed message the sender edited', () => {
  it('a typo corrected: the same entry gets the party and leaves Review', async () => {
    const { c } = await sendText('I padi BNI 21350-/');
    const before = (await entryOfCapture(c.id))!;
    expect(before).toMatchObject({ reviewState: 'needs_review', partyName: null });
    expect(await applyTextEdit(firmId, c.id, 'I paid BNI 21350-/')).toMatchObject({ status: 'edited' });
    expect(await entryOfCapture(c.id)).toMatchObject({ id: before.id, amountPaise: 2_135_000, direction: 'outflow', partyName: 'Bni', reviewState: 'auto_approved' });
    await applyTextEdit(firmId, c.id, 'I paid BNI 21350-/'); // the job run twice
    expect(await withFirm(firmId, (tx) => tx.select().from(transactions).where(eq(transactions.captureId, c.id)))).toHaveLength(1);
  });

  it('chat edited into a payment becomes an entry; a payment edited away waits in Review', async () => {
    const { c, out } = await sendText('ok sir');
    expect(out.status).toBe('not_entry');
    expect(await applyTextEdit(firmId, c.id, 'paid 3187 to Senthil gpay')).toMatchObject({ status: 'entry' });
    expect(await entryOfCapture(c.id)).toMatchObject({ amountPaise: 318_700, partyName: 'Senthil' });
    expect(await applyTextEdit(firmId, c.id, 'sorry ignore')).toMatchObject({ status: 'edited', reviewState: 'needs_review' });
  });

  it('an entry already rejected by a reviewer is not changed', async () => {
    const { c } = await sendText('paid 4291 to Senthil gpay');
    const t = (await entryOfCapture(c.id))!;
    await withFirm(firmId, (tx) => tx.update(transactions).set({ reviewState: 'rejected' }).where(eq(transactions.id, t.id)));
    expect(await applyTextEdit(firmId, c.id, 'paid 9999 to Senthil gpay')).toMatchObject({ status: 'skipped' });
    expect(await entryOfCapture(c.id)).toMatchObject({ amountPaise: 429_100, reviewState: 'rejected' });
  });
});
