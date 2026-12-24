/**
 * A bank statement is evidence for matching, never an accounting entry (real Postgres + RLS; no AI):
 * an unmatched line makes no voucher, no Ledger entry and no change in any report, until a proof or a person explains it.
 */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { and, auditLog, bankAccounts, bankLines, bankStatements, captures, closeAppDb, deBankStatementLines, deCapturePostings, deCompanies, deLedgers, deVouchers, eq, isNull, transactions, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { insertEntry, keys, putObject } from '@ledgerlens/server';
import { loadGroupExportData } from '@ledgerlens/server/export-data';
import { booksSync } from './processors/books-sync';
import { reconcile } from './processors/reconcile';
import { statementIntake } from './processors/statement-intake';
import { parseTextCapture } from './processors/parse-text';
import { settleOpeningLiabilities } from './processors/evidence';

vi.mock('server-only', () => ({}));

/* eslint-disable @typescript-eslint/no-explicit-any -- app modules are loaded at run time */
const MODULES = '@ledgerlens/modules', DE = `${MODULES}/data-entry/server`;
let AB: any, R: any, CAT: any, TXN: any, BOOKS: any, LIB: any;
let firmId = '', ownerId = '', bank = '';
let g: Awaited<ReturnType<typeof makeGroup>>;
const NOV = { from: '2026-11-01', to: '2026-11-30' };
const P = (r: number) => Math.round(r * 100);

beforeAll(async () => {
  AB = await import(`${DE}/autoBooks`);
  R = (await import(`${DE}/services/BookkeepingReportService`)).BookkeepingReportService;
  CAT = (await import(`${DE}/services/BookkeepingBankCategorizeService`)).BookkeepingBankCategorizeService;
  LIB = await import(`${DE}/lib/prisma`);
  TXN = await import(`${MODULES}/ledger/server/txn-actions`);
  BOOKS = await import(`${MODULES}/bookkeeping/server/books`);
});
afterAll(() => closeAppDb());
beforeEach(async () => {
  ({ firmId, ownerId } = await makeFirm()); // a payment number is used once per firm
  g = await makeGroup(firmId, { clientName: `Flow ${randomUUID().slice(0, 6)}` });
  bank = await withFirm(firmId, async (tx) => (await tx.insert(bankAccounts).values({ firmId, clientId: g.clientId, kind: 'bank', bankName: 'HDFC Bank', accountMasked: 'XX4321', last4: '4321', openingBalancePaise: P(50_000), openingDate: '2026-11-01' }).returning())[0]!.id);
});

const ctx = () => ({
  firmId, user: { id: ownerId, name: 'Owner', email: 'o@test.local' }, role: 'owner', firm: { settings: { max_amount_paise: 10_000_000_000 } },
  db: (fn: any) => withFirm(firmId, fn, { userId: ownerId }), can: () => true,
});
const person = () => ({ ...AB.session(firmId), userId: ownerId });
const run = async () => { await reconcile(firmId, { clientId: g.clientId }); await booksSync(firmId, g.clientId); };
const company = async () => (await withFirm(firmId, (tx) => tx.select().from(deCompanies).where(and(eq(deCompanies.clientId, g.clientId), isNull(deCompanies.deletedAt)))))[0]!.id;
const vouchers = async () => { const co = await company(); return withFirm(firmId, (tx) => tx.select().from(deVouchers).where(and(eq(deVouchers.tallyCompanyId, co), eq(deVouchers.status, 'active'), isNull(deVouchers.deletedAt)))); };
const everMade = async () => { const co = await company(); return (await withFirm(firmId, (tx) => tx.select().from(deVouchers).where(eq(deVouchers.tallyCompanyId, co)))).length; };
const ledger = async (o = { ledger: true }) => withFirm(firmId, (tx) => BOOKS.loadClientBooks(tx, firmId, g.clientId, NOV, o)) as Promise<any>;
const reports = async () => {
  const co = await company();
  return AB.inBooks(firmId, async () => {
    const s = AB.session(firmId);
    const tb: any = await R.trialBalance(s, co, {}), pl: any = await R.profitAndLoss(s, co, {}), bs: any = await R.balanceSheet(s, co, { asOf: '2027-03-31' });
    return { tb: tb.rows.map((r: any) => [r.ledgerName, r.closingPaise]).filter((r: any) => r[1]).sort(), diff: tb.totals.differencePaise, profit: pl.netProfitPaise, bsDiff: bs.differencePaise };
  });
};
type Line = [day: string, narration: string, rupees: number, utr?: string];
async function statement(lines: Line[]) {
  await withFirm(firmId, async (tx) => {
    const [s] = await tx.insert(bankStatements).values({ firmId, clientId: g.clientId, bankName: 'HDFC Bank', fileKey: `t/${randomUUID()}`, bankAccountId: bank, parseStatus: 'parsed', periodStart: new Date('2026-11-01T06:30:00Z'), periodEnd: new Date('2026-11-30T06:30:00Z') } as typeof bankStatements.$inferInsert).returning();
    for (const [day, narration, r, utr] of lines) await tx.insert(bankLines).values({ firmId, statementId: s!.id, bankAccountId: bank, postedAt: new Date(`2026-11-${day}T06:30:00Z`), narration, debitPaise: r < 0 ? P(-r) : 0, creditPaise: r > 0 ? P(r) : 0, extractedUtr: utr ?? null, lineHash: randomUUID() });
  });
  await run();
}
async function screenshot(day: string, rupees: number, utr: string, party: string, caption: string, over: object = {}) {
  const id = await withFirm(firmId, async (tx) => {
    const [c] = await tx.insert(captures).values({ firmId, clientId: g.clientId, clientGroupId: g.groupId, waMessageId: `SF${randomUUID().slice(0, 12)}`, messageTs: new Date(`2026-11-${day}T08:30:00Z`), kind: 'image', caption, status: 'extracted' }).returning();
    return insertEntry(tx, { firmId, clientId: g.clientId, clientGroupId: g.groupId, captureId: c!.id, source: 'screenshot', amountPaise: P(Math.abs(rupees)), txnAt: new Date(`2026-11-${day}T08:00:00Z`), direction: rupees < 0 ? 'outflow' : 'inflow', partyName: party, utr, accountId: bank, overallConfidence: 0.97, reviewState: 'auto_approved', txnStatus: 'success', ...over }, { captureId: c!.id, kind: 'screenshot' });
  });
  await run();
  return id;
}
const lineTxn = async (like: string) => (await withFirm(firmId, (tx) => tx.select().from(transactions).where(and(eq(transactions.clientId, g.clientId), eq(transactions.source, 'statement'))))).find((t) => t.narration?.includes(like))!;
const matchOf = async (like: string) => (await withFirm(firmId, (tx) => tx.select().from(bankLines).where(eq(bankLines.bankAccountId, bank)))).find((l) => l.narration.includes(like))!;
const PENDING: Line[] = [
  ['05', 'UPI/DR/630000000001/UNKNOWN SHOP', -333, '630000000001'], ['06', 'NEFT CR/UNKNOWN PAYER', 4500], ['07', 'BANK CHARGES QTR', -590], ['08', 'INTEREST CREDITED', 120], ['09', 'ATM WDL CASH 4321', -2000],
];

it('1, 2: a matching payment and receipt are reconciled with no second voucher or entry', async () => {
  await screenshot('03', -700, '631111111111', 'Kumar Stores', 'stationery');
  await screenshot('04', 9000, '632222222222', 'Ravi Traders', 'payment received');
  const before = { v: (await vouchers()).map((v) => v.id).sort(), made: await everMade(), r: await reports(), n: (await ledger()).entries.length };
  expect(before.v).toHaveLength(2);
  await statement([['03', 'UPI/DR/631111111111/KUMAR', -700, '631111111111'], ['04', 'UPI/CR/632222222222/RAVI', 9000, '632222222222']]);
  expect((await vouchers()).map((v) => v.id).sort()).toEqual(before.v);
  expect(await everMade()).toBe(before.made);
  expect(await reports()).toEqual(before.r);
  const l = await ledger();
  expect(l.entries).toHaveLength(before.n);
  expect(l.entries.every((e: any) => e.tally === 'matched')).toBe(true);
  expect(l.pending).toEqual([]);
});

it('3, 4, 5, 6, 11: unmatched debit, credit, charges, interest and ATM lines: zero vouchers, zero entries, reports unchanged', async () => {
  await screenshot('03', -700, '631111111111', 'Kumar Stores', 'stationery');
  const r = await reports(), made = await everMade();
  const before = await ledger();
  await statement(PENDING);
  expect(await everMade()).toBe(made); // none made, not even one cancelled later
  expect(await reports()).toEqual(r);
  for (const o of [{ ledger: true }, { ledger: false }]) {
    const l = await ledger(o);
    expect(l.entries.map((e: any) => e.source)).toEqual(['screenshot']);
    expect(l.pending).toHaveLength(5);
    expect(l.pending.every((p: any) => p.status === 'unmatched' && p.accountId === bank)).toBe(true);
    expect(l.accounts.map((a: any) => a.broughtForwardPaise)).toEqual(before.accounts.map((a: any) => a.broughtForwardPaise));
  }
  const dec = await withFirm(firmId, (tx) => BOOKS.loadClientBooks(tx, firmId, g.clientId, { from: '2026-12-01', to: '2026-12-31' }, { ledger: true })) as any;
  expect(dec.accounts.find((a: any) => a.id === bank).broughtForwardPaise).toBe(P(50_000 - 700)); // nothing pending is carried forward
  const home = (await withFirm(firmId, (tx) => BOOKS.loadBooksHome(tx, firmId, NOV, { ledger: true })) as any[]).find((x: any) => x.id === g.clientId);
  expect(home).toMatchObject({ entries: 1, inPaise: 0, outPaise: P(700), matchedLines: 0 });
  const x = await withFirm(firmId, (tx) => loadGroupExportData(tx, { firmId, groupId: g.groupId, period: '2026-11' }));
  expect(x.rows).toHaveLength(1);
  expect(x.bankUnmatched).toHaveLength(5);
  const co = await company();
  const names = (await withFirm(firmId, (tx) => tx.select({ n: deLedgers.name }).from(deLedgers).where(eq(deLedgers.tallyCompanyId, co)))).map((l) => l.n);
  expect(names.filter((n) => /suspense/i.test(n) && n !== 'Suspense A/c')).toEqual([]);
});

it('7, 10: the screenshot sent later makes the one voucher and takes the line; sent again, nothing more', async () => {
  await statement([PENDING[0]!]);
  expect(await vouchers()).toHaveLength(0);
  const id = await screenshot('05', -333, '630000000001', 'Unknown Shop', 'stationery');
  expect(await vouchers()).toHaveLength(1);
  expect(await matchOf('630000000001')).toMatchObject({ matchState: 'matched', transactionId: id });
  const l = await ledger();
  expect([l.entries.length, l.pending.length]).toEqual([1, 0]);
  await screenshot('05', -333, '630000000001', 'Unknown Shop', 'stationery', { reviewState: 'duplicate', duplicateOf: id });
  await run();
  expect(await vouchers()).toHaveLength(1);
  expect((await ledger()).entries).toHaveLength(1);
});

it('8: approving a line needs an explanation; once explained and approved, one voucher is made', async () => {
  await statement([PENDING[0]!]);
  const t = await lineTxn('630000000001');
  await expect(TXN.reviewTransaction(ctx(), t.id, { action: 'approve' })).rejects.toThrow(/Say who it was/);
  await run();
  expect(await vouchers()).toHaveLength(0);
  await TXN.editTransaction(ctx(), t.id, { partyName: 'Kumar Stores', remarks: 'stationery' });
  await TXN.reviewTransaction(ctx(), t.id, { action: 'approve' });
  await run();
  expect(await vouchers()).toHaveLength(1);
  const l = await ledger();
  expect([l.entries.length, l.pending.length]).toEqual([1, 0]);
});

it('8b: an account chosen in Books: nothing until confirmed, never Suspense, and the screenshot sent later adds no second voucher', async () => {
  await screenshot('03', -700, '631111111111', 'Kumar Stores', 'stationery'); // opens the bank ledger in Books
  await statement([PENDING[0]!, PENDING[2]!]);
  const co = await company();
  const bankLedger = (await withFirm(firmId, (tx) => tx.select().from(deBankStatementLines).where(eq(deBankStatementLines.tallyCompanyId, co))))[0]!.bankLedgerId;
  const inBooks = (fn: () => Promise<any>) => AB.inBooks(firmId, fn);
  const { proposals } = await inBooks(() => CAT.proposeForLedger(person(), co, bankLedger));
  const unknown = proposals.find((p: any) => p.description.includes('UNKNOWN SHOP'));
  expect(unknown).toMatchObject({ source: 'none', counterLedgerId: '' });
  expect(await vouchers()).toHaveLength(1); // proposing posts nothing
  const [sus, office] = await inBooks(async () => {
    const group = await LIB.prisma.bookkeepingGroup.findFirst({ where: { tallyCompanyId: co, name: 'Indirect Expenses' } });
    return [await LIB.prisma.bookkeepingLedger.create({ data: { tallyCompanyId: co, name: 'Suspense', groupId: group.id } }), await LIB.prisma.bookkeepingLedger.create({ data: { tallyCompanyId: co, name: 'Shop Expenses', groupId: group.id } })];
  });
  const commit = (ledgerId: string) => inBooks(() => CAT.commitProposals(person(), co, bankLedger, [{ lineId: unknown.lineId, counterLedgerId: ledgerId, voucherType: 'payment' }]));
  expect(await commit(sus.id)).toMatchObject({ posted: 0, errorCount: 1 });
  expect(await vouchers()).toHaveLength(1);
  expect(await commit(office.id)).toMatchObject({ posted: 1, errorCount: 0 });
  await run();
  expect(await vouchers()).toHaveLength(2);
  let l = await ledger();
  expect([l.entries.length, l.pending.length]).toEqual([2, 1]); // confirmed: now an entry; the charge still waits
  const r = await reports();
  const id = await screenshot('05', -333, '630000000001', 'Unknown Shop', 'stationery');
  await run();
  expect(await vouchers()).toHaveLength(2);
  expect(await reports()).toEqual(r);
  l = await ledger();
  expect([l.entries.length, l.pending.length]).toEqual([2, 1]);
  const [p] = await withFirm(firmId, (tx) => tx.select().from(deCapturePostings).where(eq(deCapturePostings.transactionId, id)));
  expect(p).toMatchObject({ status: 'posted' });
});

it('9: the same statement uploaded twice makes no second pending line', async () => {
  const csv = 'Date,Narration,Chq/Ref Number,Withdrawal Amt,Deposit Amt,Closing Balance\n05/11/2026,UPI-UNKNOWN SHOP,630000000001,333.00,,49667.00\n06/11/2026,NEFT CR UNKNOWN,N1,,4500.00,54167.00\n07/11/2026,UPI-OTHER SHOP,630000000003,100.00,,54067.00\n';
  for (const name of ['a.csv', 'b.csv']) {
    const id = randomUUID(), fileKey = keys.statement(firmId, id, name);
    await putObject(fileKey, Buffer.from(csv), 'text/csv');
    await withFirm(firmId, (tx) => tx.insert(bankStatements).values({ id, firmId, clientId: g.clientId, bankAccountId: bank, bankName: 'HDFC Bank', fileKey, fileName: name, source: 'upload', parseStatus: 'queued', uploadedBy: 'test' }));
    expect(await statementIntake(firmId, id)).toMatchObject({ status: 'parsed', inserted: name === 'a.csv' ? 3 : 0 });
    await run();
    const l = await ledger();
    expect([l.entries.length, l.pending.length]).toEqual([0, 3]);
    expect(await vouchers()).toHaveLength(0);
  }
});

it('a line that looks like an opening liability is only a suggestion', async () => {
  await statement([PENDING[0]!]);
  const t = await lineTxn('630000000001');
  await withFirm(firmId, (tx) => tx.update(transactions).set({ remarks: 'Same amount as the opening Rent Payable (₹333.00)' }).where(eq(transactions.id, t.id)));
  await settleOpeningLiabilities(firmId, g.clientId);
  await run();
  const l = await ledger();
  expect(l.entries).toEqual([]);
  expect(l.pending[0]).toMatchObject({ status: 'confirmation' });
  expect(await vouchers()).toHaveLength(0);
});

const ask = async (like: string[], sent = 'ASK1') => {
  const lineIds = await Promise.all(like.map(async (l) => (await matchOf(l)).id));
  const de = await withFirm(firmId, (tx) => tx.select().from(deBankStatementLines));
  const deLineIds = de.filter((d) => lineIds.some((l) => d.importBatch === `bl:${l}`)).map((d) => d.id);
  expect(deLineIds).toHaveLength(like.length);
  await withFirm(firmId, (tx) => tx.insert(auditLog).values({ firmId, action: 'wa.ask_for_proof', entity: 'client', entityId: g.clientId, createdAt: new Date('2026-12-23T05:00:00Z'), meta: { groupId: g.groupId, deLineIds, sentMessageId: sent } }));
};
const say = async (textBody: string, over: object = {}) => {
  const [c] = await withFirm(firmId, (tx) => tx.insert(captures).values({ firmId, clientId: g.clientId, clientGroupId: g.groupId, waMessageId: `T${randomUUID().slice(0, 12)}`, messageTs: new Date('2026-12-23T05:02:00Z'), kind: 'text', textBody, status: 'queued', rawMessage: { key: { id: 'x' } }, ...over }).returning());
  const out = await parseTextCapture(firmId, c!.id);
  await run();
  return out;
};
const wholeLedger = () => withFirm(firmId, (tx) => BOOKS.loadClientBooks(tx, firmId, g.clientId, { from: '2026-11-01', to: '2026-12-31' }, { ledger: true })) as Promise<any>;
const headsInBooks = async () => (await reports()).tb.map((r: any) => r[0]);

for (const words of ['that the amt for breakage fee  280', 'that the amt for breakage fee', 'breakage fee 280']) {
  it(`the answer to a question about a bank line explains that line, on its own date: "${words}"`, async () => {
    await statement([['05', 'UPI/DR/630991836979/THIRUPPA/KVBL', -280, '630991836979'], PENDING[0]!]);
    await ask(['630991836979']);
    const line = await lineTxn('630991836979');
    expect(await say(words)).toMatchObject({ status: 'entry', action: 'attach', transactionId: line.id });
    const l = await wholeLedger();
    expect([l.entries.length, l.pending.length]).toEqual([1, 1]);
    const v = await vouchers();
    expect(v.map((x) => x.date)).toEqual(['2026-11-05']);
    const heads = await headsInBooks();
    expect(heads).toContain('Breakage Fee');
    expect(heads.some((h: string) => /suspense|not known/i.test(h))).toBe(false);
  });
}

it('what is not an answer leaves the line waiting', async () => {
  await statement([['05', 'UPI/DR/630991836979/THIRUPPA/KVBL', -280, '630991836979']]);
  await ask(['630991836979']);
  for (const w of ['ok sir', 'will send the bill for that tomorrow', 'which payment?', 'good morning']) expect((await say(w)).status).toBe('not_entry');
  // Not the first message after the question, no amount and no reply mark: it may be about anything.
  expect((await say('for breakage fee', { messageTs: new Date('2026-12-23T06:00:00Z') })).status).toBe('not_entry');
  expect(await vouchers()).toHaveLength(0);
  expect((await wholeLedger()).pending).toHaveLength(1);
  // A WhatsApp reply to the question itself is an answer whenever it comes.
  expect(await say('for breakage fee', { quotedMessageId: 'ASK1', messageTs: new Date('2026-12-23T07:00:00Z') })).toMatchObject({ action: 'attach' });
  expect(await vouchers()).toHaveLength(1);
});

it('two asked lines of one amount, another name, or another amount: never guessed', async () => {
  await statement([['05', 'UPI/DR/630991836979/THIRUPPA/KVBL', -280, '630991836979'], ['09', 'UPI/DR/630991836980/SELVAM/KVBL', -280, '630991836980']]);
  await ask(['630991836979', '630991836980']);
  const two = await say('breakage fee 280');
  expect(two).toMatchObject({ action: 'ambiguous', reviewState: 'needs_review' });
  expect((await say('breakage fee 290')).status === 'entry').toBe(true);
  expect((await wholeLedger()).pending).toHaveLength(2);
});

it('the answer sent again with the amount adds no second entry', async () => {
  await statement([['05', 'UPI/DR/630991836979/THIRUPPA/KVBL', -280, '630991836979']]);
  await ask(['630991836979']);
  const line = await lineTxn('630991836979');
  expect(await say('that the amt for breakage fee')).toMatchObject({ action: 'attach', transactionId: line.id });
  expect(await say('that the amt for breakage fee  280', { messageTs: new Date('2026-12-23T05:17:00Z') })).toMatchObject({ action: 'attach', transactionId: line.id });
  const l = await wholeLedger();
  expect([l.entries.length, l.pending.length, (await vouchers()).length]).toEqual([1, 0, 1]);
});

it('User login · deleting a voucher asks its bank line again, for a photo and for an answered line', async () => {
  const D = await import(`${DE}/ownerDelete`);
  const o = { ...ctx(), clientId: g.clientId, clientName: 'Flow', impersonating: false };
  await statement([['05', 'UPI/DR/630000000901/KANNAN STORES', -731, '630000000901'], ['06', 'UPI/DR/630000000902/MANI', -253, '630000000902']]);
  await screenshot('05', -731, '630000000901', 'Kannan Stores', 'tea');
  await withFirm(firmId, (tx) => tx.update(transactions).set({ narration: 'Shop rent', reviewedBy: ownerId, reviewedAt: new Date() }).where(and(eq(transactions.clientId, g.clientId), eq(transactions.source, 'statement'), eq(transactions.amountPaise, P(253)), eq(transactions.reviewState, 'auto_approved'))));
  await run();
  const before = await vouchers();
  expect(before.map((v) => Number(v.totalDebitPaise)).sort()).toEqual([P(253), P(731)]);
  for (const v of before) await D.deleteOwnerVoucher(o, v.id);
  await run(); await run();
  expect(await vouchers()).toHaveLength(0);
  const open = (await withFirm(firmId, (tx) => tx.select().from(transactions).where(and(eq(transactions.clientId, g.clientId), eq(transactions.source, 'statement'))))).filter((t) => t.reviewState !== 'rejected');
  expect(open.map((t) => Number(t.amountPaise)).sort()).toEqual([P(253), P(731)]);
  expect(open.every((t) => !t.reviewedBy)).toBe(true);
});
