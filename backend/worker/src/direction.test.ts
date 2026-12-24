/** Who gave money to whom: the caption read together with the way the money moved (real Postgres; mock readers). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { MockExtractor, writeMockPng } from '@ledgerlens/core';
import { goodRaw } from '@ledgerlens/core/testutil';
import { bankAccounts, bankLines, bankStatements, deBankStatementLines, captures, closeAppDb, deCapturePostings, deLedgers, deVoucherEntries, deVouchers, entryProofs, eq, sql, transactions, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { ingestMedia } from './processors/ingest';
import { processExtract } from './processors/extract';
import { booksSync } from './processors/books-sync';
import { reconcile } from './processors/reconcile';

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

const shotOf = (dir: 'in' | 'out', amount: string, who: string) => dir === 'out' ? shot(amount, who)
  : shot(amount, null, { screenshot_perspective: 'receiver', payer: { name: who, vpa: null, account_masked: null, bank: 'Axis Bank' }, payee: { name: null, vpa: null, account_masked: 'XXXX4321', bank: 'HDFC Bank' } } as never);
let amt = 100;
async function post(caption: string, dir: 'in' | 'out', who = 'Samitha K') { const { c } = await sendImage(await shotOf(dir, String(++amt), who), caption); await sync(); const t = (await entryOf(c.id))!; return { t, v: await voucher(t.id) }; }

const groupOf = async (name: string) => ((await withFirm(firmId, (tx) => tx.execute(sql`select g.name as g from de_ledgers l join de_groups g on g.id = l.group_id where l.firm_id = ${firmId} and l.name = ${name}`))) as unknown as { g: string }[])[0]?.g;

describe('the same words, by the way the money moved', () => {
  // caption, side, voucher (the other side's ledger; {who} the person), its group
  const POSTS: [string, 'in' | 'out', string, string][] = [
    ['frnd help', 'in', '{who}', 'Current Liabilities'], ['frnd help', 'out', '{who}', 'Current Assets'],
    ['help', 'in', '{who}', 'Current Liabilities'], ['help', 'out', '{who}', 'Current Assets'],
    ['loan', 'in', '{who} Loan A/c', 'Loans (Liability)'], ['loan', 'out', '{who} Loan A/c', 'Current Assets'],
    ['loan returned', 'in', '{who} Loan A/c', 'Current Assets'], ['loan returned', 'out', '{who} Loan A/c', 'Loans (Liability)'],
    ['advance', 'out', '{who}', 'Sundry Creditors'], ['advance received', 'in', '{who}', 'Sundry Debtors'],
    ['refund', 'in', '{who}', 'Sundry Creditors'], ['refund received', 'in', '{who}', 'Sundry Creditors'], ['refund given', 'out', '{who}', 'Sundry Debtors'],
    ['supplier payment', 'out', '{who}', 'Sundry Creditors'], ['customer collection', 'in', '{who}', 'Sundry Debtors'],
    ['personal transfer', 'out', 'Drawings', 'Capital Account'], ['capital', 'out', 'Capital A/c', 'Capital Account'],
  ];
  it.each(POSTS.map((p, i) => [...p, i] as const))('"%s" + %s → %s (%s)', async (caption, dir, ledger, group, i) => {
    const who = `Per${String.fromCharCode(97 + i)}an Raj`, l = ledger.replace('{who}', who);
    const { t, v } = await post(caption, dir, who), a = Number(t.amountPaise) / 100;
    expect(v).toBe(dir === 'in' ? `receipt | Cr ${l} ${a} | Dr ${HDFC} ${a}` : `payment | Cr ${HDFC} ${a} | Dr ${l} ${a}`);
    expect(await groupOf(l)).toBe(group);
  }, 30_000);
  it.each([['advance received', 'out'], ['loan given', 'in'], ['refund given', 'in'], ['supplier payment', 'in'], ['customer collection', 'out'], ['received from Asha', 'out'], ['paid to Asha', 'in'], ['reimbursement', 'in'], ['reimbursement', 'out'], ['paid to Asha', 'out']] as const)('"%s" + %s is asked, not posted', async (caption, dir) => {
    const { t, v } = await post(caption, dir, 'Asha');
    expect([v, t.reviewState]).toEqual([null, 'needs_review']);
  }, 30_000);
  it('a loan given and its return are on one account', async () => {
    await post('loan', 'out', 'Kiran Dev'); amt--;
    const { v } = await post('loan returned', 'in', 'Kiran Dev');
    expect(v).toContain('Cr Kiran Dev Loan A/c');
    const [b] = (await withFirm(firmId, (tx) => tx.execute(sql`select sum(case when e.entry_type = 'dr' then e.amount_paise else -e.amount_paise end)::text as n from de_voucher_entries e join de_ledgers l on l.id = e.ledger_id where l.firm_id = ${firmId} and l.name = 'Kiran Dev Loan A/c'`))) as unknown as { n: string }[];
    expect(b!.n).toBe('0');
  });
});

describe('the bank decides which way the money went', () => {
  const line = async (ref: string, rupees: number, side: 'in' | 'out') => withFirm(firmId, async (tx) => {
    const [acct] = await tx.select().from(bankAccounts).where(sql`${bankAccounts.clientId} = ${g.clientId} and ${bankAccounts.kind} = 'bank'`);
    const [s] = await tx.insert(bankStatements).values({ firmId, clientId: g.clientId, bankName: 'HDFC Bank', fileKey: `t/${ref}`, bankAccountId: acct!.id, parseStatus: 'parsed', periodStart: new Date('2026-10-01T06:30:00Z'), periodEnd: new Date('2026-10-31T06:30:00Z') } as never).returning();
    const [l] = await tx.insert(bankLines).values({ firmId, statementId: s!.id, bankAccountId: acct!.id, postedAt: new Date('2026-10-10T06:30:00Z'), narration: `UPI/${side === 'in' ? 'CR' : 'DR'}/${ref}/FRIEND`, debitPaise: side === 'out' ? rupees * 100 : 0, creditPaise: side === 'in' ? rupees * 100 : 0, extractedUtr: ref, lineHash: `h-${ref}` } as never).returning();
    return l!;
  });
  const settle = async () => { await reconcile(firmId, { clientId: g.clientId }); await sync(); };
  it('a photo read as received, on a withdrawal: Payment, matched to that withdrawal', async () => {
    const { t, v } = await post('frnd help', 'in', 'Vasan Kumar');
    expect(v).toMatch(/^receipt/);
    const l = await line(t.utr!, amt, 'out'); await settle();
    expect(await voucher(t.id)).toBe(`payment | Cr ${HDFC} ${amt} | Dr Vasan Kumar ${amt}`);
    const [now] = await withFirm(firmId, (tx) => tx.select().from(transactions).where(eq(transactions.id, t.id)));
    expect(now).toMatchObject({ direction: 'outflow', bankLineId: l.id, reconState: 'matched' });
    const linked = await withFirm(firmId, (tx) => tx.select({ d: deBankStatementLines.debitPaise, type: deVoucherEntries.entryType, code: deVouchers.voucherTypeCode, st: deVouchers.status }).from(deBankStatementLines).innerJoin(deVoucherEntries, eq(deVoucherEntries.bankStatementLineId, deBankStatementLines.id)).innerJoin(deVouchers, eq(deVouchers.id, deVoucherEntries.voucherId)).where(eq(deBankStatementLines.importBatch, `bl:${l.id}`)));
    expect(linked.map((x) => [Number(x.d), x.type, x.code, x.st])).toEqual([[amt * 100, 'cr', 'payment', 'active']]);
  }, 40_000);
  it('a deposit stays a Receipt, and the same photo again makes nothing new', async () => {
    const { t } = await post('frnd help', 'in', 'Deepa Mohan'); const a = amt;
    await line(t.utr!, a, 'in'); await settle();
    expect(await voucher(t.id)).toBe(`receipt | Cr Deepa Mohan ${a} | Dr ${HDFC} ${a}`);
    const { c } = await sendImage(await shot(String(a), null, { utr: t.utr, screenshot_perspective: 'receiver', payer: { name: 'Deepa Mohan', vpa: null, account_masked: null, bank: 'Axis Bank' }, payee: { name: null, vpa: null, account_masked: 'XXXX4321', bank: 'HDFC Bank' } } as never), 'frnd help'); await settle();
    const live = (await entries()).filter((x) => x.utr === t.utr && !['duplicate', 'rejected'].includes(x.reviewState));
    expect([live.length, c.id !== t.captureId]).toEqual([1, true]);
  }, 40_000);
  it('the message says received, the bank says paid: Review, and its voucher is taken back', async () => {
    const { t, v } = await post('advance received', 'in', 'Gopal Das');
    expect(v).toMatch(/^receipt/);
    await line(t.utr!, amt, 'out'); await settle();
    const [now] = await withFirm(firmId, (tx) => tx.select().from(transactions).where(eq(transactions.id, t.id)));
    expect([now!.reviewState, now!.validationFlags?.includes('CAPTION_PURPOSE_MISMATCH'), await voucher(t.id)]).toEqual(['needs_review', true, null]);
  }, 40_000);
  it('no side shown and an open caption: Review; the bank line then answers it', async () => {
    const { c } = await sendImage(await shot(String(++amt), 'Hari Prasad', { screenshot_perspective: 'unknown', payer: { name: null, vpa: null, account_masked: null, bank: null }, payee: { name: 'Hari Prasad', vpa: null, account_masked: null, bank: null } } as never), 'frnd help'); await sync();
    const t = (await entryOf(c.id))!;
    expect([t.reviewState, await voucher(t.id)]).toEqual(['needs_review', null]);
    await line(t.utr!, amt, 'out'); await settle();
    expect(await voucher(t.id)).toBe(`payment | Cr ${HDFC} ${amt} | Dr Hari Prasad ${amt}`);
  }, 40_000);
  it('a bank line on its own makes no voucher; every voucher balances', async () => {
    await line('628899990001', 77, 'out'); await settle();
    const own = (await entries()).find((x) => x.source === 'statement' && Number(x.amountPaise) === 7700)!;
    expect(await voucher(own.id)).toBeNull();
  }, 40_000);
});
