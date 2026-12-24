/**
 * The accounting audit's defects, each as it was found (real Postgres + RLS; no AI): a typed message, a read bill or a
 * bank line → Ledger → approval → Books voucher → balances and returns. Expected figures are worked out by hand.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { and, bankAccounts, bankLines, bankStatements, captures, clients, closeAppDb, deBankStatementLines, deCapturePostings, deCompanies, deLedgers, dePayrollRuns, deVoucherEntries, deVouchers, entryProofs, eq, isNull, sql, transactions, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { parseTextCapture } from './processors/parse-text';
import { booksSync } from './processors/books-sync';
import { syncStatementEntries } from './processors/statement-entries';
import { gstinAgrees } from './processors/doc-matching';

vi.mock('server-only', () => ({}));

/* eslint-disable @typescript-eslint/no-explicit-any -- report shapes come from the app module, loaded at run time */
const MODULES = '@ledgerlens/modules', DE = `${MODULES}/data-entry/server`;
let AB: any, R: any, GST: any, POST: any, AGST: any, LED: any, TXN: any, CHECK: any, PAY: any;
let firmId = '', ownerId = '';
let g: Awaited<ReturnType<typeof makeGroup>>;
let bank = '';
const HDFC = 'HDFC Bank XX4321';
const P = (r: number) => Math.round(r * 100);

async function newClient(name: string, gstin?: string) {
  g = await makeGroup(firmId, { clientName: `${name} ${randomUUID().replace(/[^a-f]/g, '').slice(0, 5)}q` });
  await withFirm(firmId, async (tx) => {
    if (gstin) await tx.update(clients).set({ gstin }).where(eq(clients.id, g.clientId));
    const [a] = await tx.insert(bankAccounts).values({ firmId, clientId: g.clientId, kind: 'bank', bankName: 'HDFC Bank', accountMasked: 'XX4321', last4: '4321' }).returning();
    bank = a!.id;
  });
}
beforeAll(async () => {
  ({ firmId, ownerId } = await makeFirm());
  AB = await import(`${DE}/autoBooks`);
  R = (await import(`${DE}/services/BookkeepingReportService`)).BookkeepingReportService;
  LED = (await import(`${DE}/services/BookkeepingLedgerService`)).BookkeepingLedgerService;
  GST = await import(`${DE}/engine/gst`);
  POST = await import(`${DE}/engine/posting`);
  AGST = await import(`${DE}/autoGst`);
  CHECK = await import(`${DE}/voucherCheck`);
  PAY = await import(`${DE}/lib/prisma`);
  TXN = await import(`${MODULES}/ledger/server/txn-actions`);
});
afterAll(() => closeAppDb());

const ctx = () => ({
  firmId, user: { id: ownerId, name: 'Owner', email: 'o@test.local' }, role: 'owner', firm: { settings: { max_amount_paise: 10_000_000_000 } },
  db: (fn: any) => withFirm(firmId, fn, { userId: ownerId }), can: () => true,
});
const inBooks = <T>(fn: (session: any) => Promise<T>): Promise<T> => AB.inBooks(firmId, () => fn(AB.session(firmId)));
const company = async () => (await withFirm(firmId, (tx) => tx.select().from(deCompanies).where(and(eq(deCompanies.clientId, g.clientId), isNull(deCompanies.deletedAt)))))[0]!.id;
const sync = () => booksSync(firmId, g.clientId);
const posting = async (id: string) => (await withFirm(firmId, (tx) => tx.select().from(deCapturePostings).where(eq(deCapturePostings.transactionId, id))))[0];
const entry = async (id: string) => (await withFirm(firmId, (tx) => tx.select().from(transactions).where(eq(transactions.id, id))))[0]!;

async function voucher(id: string): Promise<string> {
  const p = await posting(id);
  if (!p?.voucherId || p.status !== 'posted') {
    const e = await entry(id);
    return e.reviewState === 'needs_review' ? `held: ${e.validationFlags.join(',')}` : `not posted: ${p?.error}`;
  }
  return withFirm(firmId, async (tx) => {
    const [v] = await tx.select().from(deVouchers).where(eq(deVouchers.id, p.voucherId!));
    const ls = await tx.select({ n: deLedgers.name, t: deVoucherEntries.entryType, a: deVoucherEntries.amountPaise }).from(deVoucherEntries).innerJoin(deLedgers, eq(deLedgers.id, deVoucherEntries.ledgerId)).where(eq(deVoucherEntries.voucherId, v!.id));
    const sum = (t: string) => ls.filter((l) => l.t === t).reduce((n, l) => n + Number(l.a), 0);
    expect(sum('dr')).toBe(sum('cr'));
    return [v!.voucherTypeCode, ...ls.map((l) => `${l.t === 'dr' ? 'Dr' : 'Cr'} ${l.n} ${Number(l.a) / 100}`).sort()].join(' | ');
  });
}
async function send(body: string, day = '12') {
  const [c] = await withFirm(firmId, (tx) => tx.insert(captures).values({
    firmId, clientId: g.clientId, clientGroupId: g.groupId, waMessageId: `AF${randomUUID().slice(0, 12)}`, messageTs: new Date(`2026-10-${day}T06:30:00Z`), kind: 'text', textBody: body, status: 'queued',
  }).returning());
  await parseTextCapture(firmId, c!.id);
  await sync();
  const [p] = await withFirm(firmId, (tx) => tx.select().from(entryProofs).where(eq(entryProofs.captureId, c!.id)));
  return p!.transactionId;
}
const text = async (body: string, day?: string) => voucher(await send(body, day));
const approve = async (id: string) => { await TXN.reviewTransaction(ctx(), id, { action: 'approve' }); await sync(); return voucher(id); };
const edit = async (id: string, patch: object) => { await TXN.editTransaction(ctx(), id, patch); };
let n = 0;
async function bill(kind: 'sale' | 'purchase' | 'expense', party: string, taxable: number, tax: number, over: { narration?: string; asset?: string; rcm?: boolean; total?: number; billNo?: string; gstin?: string } = {}) {
  const [c] = await withFirm(firmId, (tx) => tx.insert(captures).values({
    firmId, clientId: g.clientId, clientGroupId: g.groupId, waMessageId: `AF${randomUUID().slice(0, 12)}`, messageTs: new Date('2026-10-12T06:30:00Z'), kind: 'image', status: 'extracted',
  } as typeof captures.$inferInsert).returning());
  const [t] = await withFirm(firmId, (tx) => tx.insert(transactions).values({
    firmId, clientId: g.clientId, clientGroupId: g.groupId, captureId: c!.id, shortId: randomUUID().slice(0, 8).toUpperCase(), amountPaise: P(over.total ?? taxable + tax), txnAt: new Date('2026-10-10T06:30:00Z'),
    direction: kind === 'sale' ? 'inflow' : 'outflow', provider: 'other', txnStatus: 'success', source: 'bill', reviewState: 'auto_approved', payMode: 'unknown', partyName: party,
    billNo: over.billNo ?? `B-${++n}`, billKind: kind, narration: over.narration ?? null,
    billTax: { ...(kind === 'expense' ? { itc: true } : {}), partyGstin: over.gstin ?? '33AAHFC1187L1ZD', taxablePaise: P(taxable), cgstPaise: tax ? P(tax / 2) : null, sgstPaise: tax ? P(tax / 2) : null, igstPaise: null, ...(over.rcm ? { reverseCharge: true } : {}), ...(over.asset ? { asset: true, assetName: over.asset } : {}) },
    valueSources: { amount: 'printed', date: 'printed', tax: 'printed', party: 'printed' },
  } as typeof transactions.$inferInsert).returning());
  await sync();
  return t!.id;
}
const closing = async (name: string) => { const co = await company(); const tb = await inBooks((s) => R.trialBalance(s, co, {})) as any; return (tb.rows.find((r: any) => r.ledgerName === name)?.closingPaise ?? 0) / 100; };
const ledgerNames = async () => { const co = await company(); return (await withFirm(firmId, (tx) => tx.select({ n: deLedgers.name }).from(deLedgers).where(eq(deLedgers.tallyCompanyId, co)))).map((l) => l.n); };
async function healthy() {
  const co = await company();
  expect((await inBooks((s) => R.trialBalance(s, co, {})) as any).totals.differencePaise).toBe(0);
  expect((await inBooks((s) => R.balanceSheet(s, co, { asOf: '2027-03-31' })) as any).differencePaise).toBe(0);
}

describe('1. bill numbers', () => {
  beforeEach(() => newClient('Bill Ref Co'));
  it('"against bill VS/201" settles the named party, with no ledger made from the words', async () => {
    const pay = await send('Paid 53,100 to Steel House against bill VS/201 hdfc');
    const got = (await entry(pay)).reviewState === 'needs_review' ? await approve(pay) : await voucher(pay);
    expect(got).toBe(`payment | Cr ${HDFC} 53100 | Dr Steel House 53100`);
    const inn = await send('Received 100000 from Arun Motors against bill AE/17 hdfc');
    expect((await entry(inn)).reviewState === 'needs_review' ? await approve(inn) : await voucher(inn)).toBe(`receipt | Cr Arun Motors 100000 | Dr ${HDFC} 100000`);
    expect((await ledgerNames()).filter((x) => /against/i.test(x))).toEqual([]);
    await healthy();
  });
  it('a bill number larger than the amount is never approved as the amount', async () => {
    const id = await send('Paid 5000 to Steel House against bill 20145 hdfc');
    expect((await entry(id)).reviewState).toBe('needs_review');
    await expect(approve(id)).rejects.toThrow(/more than one amount/);
    await edit(id, { amountPaise: 500_000 });
    expect(await approve(id)).toBe(`payment | Cr ${HDFC} 5000 | Dr Steel House 5000`);
  });
});

describe('2. approval', () => {
  beforeEach(() => newClient('Approval Co'));
  it('a purchase whose words leave its nature open needs the detail, then posts as a purchase', async () => {
    const id = await send('Purchased steel 16000 from Kovai Steels on credit');
    if ((await entry(id)).reviewState !== 'needs_review') return expect(await voucher(id)).toMatch(/^purchase/);
    await expect(approve(id)).rejects.toThrow(/what this was for/);
    await edit(id, { remarks: 'purchased goods from Kovai Steels on credit' });
    expect(await approve(id)).toBe('purchase | Cr Kovai Steels 16000 | Dr Purchases 16000');
  });
  it('an instalment needs its interest; changing the date does not clear the doubt', async () => {
    const bare = await send('EMI paid 1000 to Bajaj Finance hdfc');
    expect(await voucher(bare)).toMatch(/^not posted: .*principal and the interest/);
    const id = await send('loan EMI paid 26000 to Bajaj Finance hdfc');
    await expect(approve(id)).rejects.toThrow(/principal and interest/);
    await edit(id, { txnAt: '2026-10-13T06:30:00+00:00' });
    await expect(approve(id)).rejects.toThrow(/principal and interest/);
    await edit(id, { remarks: 'principal 23000 interest 3000' });
    expect(await approve(id)).toBe(`payment | Cr ${HDFC} 26000 | Dr Bajaj Finance Loan A/c 23000 | Dr Interest on Loan 3000`);
  });
  it('TDS deducted from a payment is never lost, and an office asset is not an expense', async () => {
    const tds = await send('paid 9000 professional fees to Ramesh after tds 1000 hdfc');
    await edit(tds, { remarks: 'professional fees after tds' });
    expect(await approve(tds)).toMatch(/^not posted: TDS was deducted/);
    const pc = await send('purchased computer 45000 for office hdfc');
    await edit(pc, { direction: 'outflow', remarks: 'purchased computer for office' });
    expect(await approve(pc)).toBe(`purchase | Cr ${HDFC} 45000 | Dr Computer 45000`);
    const co = await company();
    expect((await inBooks((s) => R.trialBalance(s, co, {})) as any).rows.find((r: any) => r.ledgerName === 'Computer').primaryGroupName).toBe('Fixed Assets');
  });
  it('loan interest never reduces the loan, and "previous bill" never becomes a ledger', async () => {
    const i = await send('interest paid on loan 2200 hdfc');
    await edit(i, { partyName: 'Bajaj Finance' });
    expect(await approve(i)).toBe(`payment | Cr ${HDFC} 2200 | Dr Interest on Loan 2200`);
    const c = await send('cheque returned unpaid Arun Stores 5000 hdfc');
    await edit(c, { direction: 'outflow', partyName: 'Arun Stores', remarks: 'paid back to Arun Stores against previous bill' });
    expect(await approve(c)).toBe(`payment | Cr ${HDFC} 5000 | Dr Arun Stores 5000`);
  });
  it('a promise to pay is not a payment until a person says it was paid', async () => {
    const id = await send('will pay 5000 to Vel tomorrow');
    await expect(approve(id)).rejects.toThrow(/does not say it was made/);
  });
});

describe('3. salary and wages', () => {
  it('clears what is outstanding and no more; the rest is expense', async () => {
    await newClient('Kovil Works');
    expect(await text('outstanding salary 7000')).toBe('journal | Cr Salary Payable 7000 | Dr Salary 7000');
    expect(await text('salary paid 18000 to Suresh hdfc', '13')).toBe(`payment | Cr ${HDFC} 18000 | Dr Salary 11000 | Dr Salary Payable 7000`);
    expect(await text('salary paid 9000 to Suresh hdfc', '14')).toBe(`payment | Cr ${HDFC} 9000 | Dr Salary 9000`);
    expect(await closing('Salary Payable')).toBe(0);
    expect(await closing('Salary')).toBe(27000); // 7,000 + 11,000 + 9,000
    expect(await text('paid outstanding salary 4000 hdfc', '15')).toMatch(/^not posted: .*nothing outstanding/);
  });
  it('an earlier payment entered late does not settle what a later one already did', async () => {
    await newClient('Late Co');
    await text('outstanding salary 7000', '01');
    expect(await text('paid outstanding salary 7000 hdfc', '10')).toContain('Dr Salary Payable 7000');
    expect(await text('salary paid 5000 to Ravi hdfc', '05')).toBe(`payment | Cr ${HDFC} 5000 | Dr Salary 5000`);
    expect(await closing('Salary Payable')).toBe(0);
  });
});

describe('3b. payroll', () => {
  it('a salary paid before the payroll date clears the payable; more than was owed is an advance, not a settlement', async () => {
    await newClient('Payroll Co');
    expect(await text('outstanding salary 28000', '31')).toContain('Cr Salary Payable 28000');
    const co = await company();
    await withFirm(firmId, (tx) => tx.insert(dePayrollRuns).values({ firmId, tallyCompanyId: co, period: '2026-10', status: 'posted' }));
    expect(await text('salary paid 20000 to Arun hdfc', '19')).toBe(`payment | Cr ${HDFC} 20000 | Dr Salary Payable 20000`);
    expect(await text('salary paid 10000 to Divya hdfc', '20')).toBe(`payment | Cr ${HDFC} 10000 | Dr Salary Advance 2000 | Dr Salary Payable 8000`);
    expect(await closing('Salary Payable')).toBe(0);
    expect(await closing('Salary')).toBe(28000);
    await healthy();
  });
});

describe('4. prepaid', () => {
  it('is an asset until its month, and never used up beyond what is left', async () => {
    await newClient('Prepaid Co');
    expect(await text('prepaid insurance 12000 paid hdfc')).toBe(`payment | Cr ${HDFC} 12000 | Dr Prepaid Insurance 12000`);
    expect(await text('prepaid rent 6000 paid hdfc')).toBe(`payment | Cr ${HDFC} 6000 | Dr Prepaid Rent 6000`);
    expect(await text('insurance expense for the month 1000 transferred from prepaid insurance', '20')).toBe('journal | Cr Prepaid Insurance 1000 | Dr Insurance 1000');
    expect(await closing('Prepaid Insurance')).toBe(11000);
    expect(await text('insurance expense 50000 transferred from prepaid insurance', '21')).toMatch(/^(not posted|held)/);
    const co = await company();
    expect((await inBooks((s) => R.profitAndLoss(s, co, {})) as any).netProfitPaise).toBe(-P(1000));
    await healthy();
  });
});

describe('5. settling what is owed or due', () => {
  it('reduces the balance and never books the expense or income again', async () => {
    await newClient('Settle Co');
    await text('provision for audit fees 5000');
    expect(await text('paid audit fees payable 5000 hdfc', '14')).toBe(`payment | Cr ${HDFC} 5000 | Dr Audit Fees Payable 5000`);
    expect(await closing('Audit Fees')).toBe(5000);
    expect(await closing('Audit Fees Payable')).toBe(0);
    await text('accrued interest income 5000');
    expect(await text('received accrued interest 5000 hdfc', '15')).toBe(`receipt | Cr Accrued Interest Receivable 5000 | Dr ${HDFC} 5000`);
    expect(await closing('Interest Income')).toBe(-5000);
    expect(await text('received accrued interest 800 hdfc', '16')).toMatch(/^not posted: .*₹0\.00 receivable/);
    await healthy();
  });
});

describe('6. GSTIN of a party that came from opening balances', () => {
  it('is filled from its invoice; one already there is kept', async () => {
    await newClient('Gstin Co');
    await text('paid rent 100 cash');
    const co = await company();
    await inBooks(async (s) => {
      const gr = await PAY.prisma.bookkeepingGroup.findFirst({ where: { tallyCompanyId: co, name: 'Sundry Debtors' } });
      await LED.create(s, co, { name: 'Arun Stores', groupId: gr.id, openingBalancePaise: 100000, openingBalanceType: 'dr' });
    });
    await bill('sale', 'Arun Stores', 10000, 1800);
    const gstin = async () => (await withFirm(firmId, (tx) => tx.select({ g: deLedgers.gstin }).from(deLedgers).where(and(eq(deLedgers.tallyCompanyId, co), eq(deLedgers.name, 'Arun Stores')))))[0]!.g;
    expect(await gstin()).toBe('33AAHFC1187L1ZD');
    const r1 = JSON.stringify(await inBooks(() => GST.gstr1(co, '2026-10-01', '2026-10-31')));
    expect(r1).toContain('33AAHFC1187L1ZD');
    await bill('sale', 'Arun Stores', 500, 90, { gstin: '29AAGCB7383J1Z4' });
    expect(await gstin()).toBe('33AAHFC1187L1ZD');
  });
});

describe('7. opening balances', () => {
  it('a bank opening with nothing against it is reported, not balanced by an entry', async () => {
    await newClient('Opening Co');
    await withFirm(firmId, (tx) => tx.update(bankAccounts).set({ openingBalancePaise: P(600000) } as any).where(eq(bankAccounts.id, bank)));
    await text('paid rent 100 hdfc');
    const co = await company();
    const tb = await inBooks((s) => R.trialBalance(s, co, {})) as any;
    expect(tb.totals).toMatchObject({ balanced: false, differencePaise: P(600000), openingDifferencePaise: P(600000) });
    expect((await ledgerNames()).filter((x) => /difference|capital/i.test(x))).toEqual([]);
  });
});

describe('8. sale of an asset', () => {
  it('cost and depreciation leave the books and the loss is booked', async () => {
    await newClient('Asset Co');
    await bill('purchase', 'City Systems', 45000, 0, { asset: 'Computer' });
    await text('Monthly depreciation on computer 5000');
    expect(await text('sold old computer 30000 gpay hdfc', '20')).toBe(`receipt | Cr Computer 45000 | Dr Accumulated Depreciation 5000 | Dr ${HDFC} 30000 | Dr Loss on Sale of Assets 10000`);
    expect(await closing('Computer')).toBe(0);
    expect(await closing('Sales')).toBe(0);
    await healthy();
  });
  it('many things on one ledger: the cost is asked for, then the profit is right', async () => {
    await newClient('Furniture Co');
    await bill('purchase', 'Wood Works', 50000, 0, { asset: 'Furniture' });
    await text('Monthly depreciation on furniture 9000');
    const id = await send('sold old furniture 3000 cash', '20');
    expect(await voucher(id)).toMatch(/^not posted: .*cost 10000 depreciation 7500/);
    await edit(id, { narration: 'sold old furniture 3000 cash cost 10000 depreciation 7500' });
    await sync();
    expect(await voucher(id)).toBe('receipt | Cr Furniture 10000 | Cr Profit on Sale of Assets 500 | Dr Accumulated Depreciation 7500 | Dr Cash 3000');
    await healthy();
  });
  it('no such asset in Books: not booked as a sale', async () => {
    await newClient('No Asset Co');
    expect(await text('sold old machine 8000 cash')).toMatch(/^not posted: .*not an ordinary sale/);
  });
});

describe('9. classification and names', () => {
  beforeEach(() => newClient('Class Co'));
  it('a deposit is an asset; it comes back only as far as it was given', async () => {
    expect(await text('security deposit paid 20000 for office to landlord hdfc')).toBe(`payment | Cr ${HDFC} 20000 | Dr Security Deposit 20000`);
    expect(await text('security deposit refund received 20000 from Landlord Babu hdfc', '20')).toBe(`receipt | Cr Security Deposit 20000 | Dr ${HDFC} 20000`);
    expect(await closing('Security Deposit')).toBe(0);
  });
  it('no purpose: Suspense, and the right expense once a person says', async () => {
    const id = await send('Paid 7777 hdfc');
    expect(await voucher(id)).toBe(`payment | Cr ${HDFC} 7777 | Dr Suspense A/c 7777`);
    await edit(id, { narration: 'office rent' });
    await sync();
    expect(await voucher(id)).toBe(`payment | Cr ${HDFC} 7777 | Dr Rent 7777`);
  });
  it('"Mani" is not taken for "Mani Traders"', async () => {
    await text('advance received 15000 from Mani Traders hdfc');
    expect(await text('received 500 from Mani hdfc', '13')).toBe('held: PARTY_UNCLEAR');
    expect(await text('received 700 from Mani Stores hdfc', '13')).toBe(`receipt | Cr Mani Stores 700 | Dr ${HDFC} 700`);
    expect(await closing('Mani Traders')).toBe(-15000);
  });
});

describe('10. bank reconciliation', () => {
  it('an entry the statement line made is matched to that line', async () => {
    await newClient('Brs Co');
    const line = await withFirm(firmId, async (tx) => {
      const [s] = await tx.insert(bankStatements).values({ firmId, clientId: g.clientId, bankAccountId: bank, fileKey: `t/${randomUUID()}.csv`, bankName: 'HDFC Bank', parseStatus: 'parsed', periodStart: new Date('2026-10-01'), periodEnd: new Date('2026-10-31') } as any).returning();
      const [l] = await tx.insert(bankLines).values({ firmId, statementId: s!.id, bankAccountId: bank, postedAt: new Date('2026-10-26T06:30:00Z'), narration: 'BANK CHARGES SMS ALERT', debitPaise: 23600, creditPaise: 0, lineHash: randomUUID() } as any).returning();
      await syncStatementEntries(tx, firmId, g.clientId);
      return l!.id;
    });
    await sync();
    const status = async () => (await withFirm(firmId, (tx) => tx.select().from(deBankStatementLines).where(eq(deBankStatementLines.importBatch, `bl:${line}`))))[0]!.status;
    const [own] = await withFirm(firmId, (tx) => tx.select({ id: transactions.id }).from(transactions).where(eq(transactions.bankLineId, line)));
    // A statement only checks: with nothing to match it, even a charge waits with no voucher.
    expect(await status()).toBe('unmatched');
    expect((await posting(own!.id))?.voucherId ?? null).toBeNull();
    // A person says what it was: now it is booked, and matched to its line.
    await edit(own!.id, { remarks: 'bank charges' });
    await sync();
    expect(await voucher(own!.id)).toBe(`payment | Cr ${HDFC} 236 | Dr Bank Charges 236`);
    expect(await status()).toBe('matched');
  });
  it('a transfer between own accounts is matched to its one contra voucher, and left alone when two fit', async () => {
    await newClient('Transfer Co');
    const icici = /ICICI/;
    await withFirm(firmId, (tx) => tx.insert(bankAccounts).values({ firmId, clientId: g.clientId, kind: 'bank', bankName: 'ICICI Bank', last4: '8765', accountMasked: 'XX8765' } as any));
    expect(await text('transferred 25000 from hdfc to icici', '25')).toMatch(icici);
    expect(await text('transferred 7000 from hdfc to icici', '25')).toMatch(icici);
    expect(await approve(await send('transferred 7000 from hdfc to icici', '26'))).toMatch(icici); // held first as a possible repeat
    const ids = await withFirm(firmId, async (tx) => {
      const [s] = await tx.insert(bankStatements).values({ firmId, clientId: g.clientId, bankAccountId: bank, fileKey: `t/${randomUUID()}.csv`, bankName: 'HDFC Bank', parseStatus: 'parsed', periodStart: new Date('2026-10-01'), periodEnd: new Date('2026-10-31') } as any).returning();
      const line = async (amount: number) => (await tx.insert(bankLines).values({ firmId, statementId: s!.id, bankAccountId: bank, postedAt: new Date('2026-10-25T06:30:00Z'), narration: `TRF TO ICICI BANK 8765 ${amount}`, debitPaise: P(amount), creditPaise: 0, matchState: 'ignored', ignoreReason: 'transfer', lineHash: randomUUID() } as any).returning())[0]!.id;
      return [await line(25000), await line(7000)];
    });
    await sync();
    const state = async (id: string) => (await withFirm(firmId, (tx) => tx.select().from(deBankStatementLines).where(eq(deBankStatementLines.importBatch, `bl:${id}`))))[0]!.status;
    expect(await state(ids[0]!)).toBe('matched');
    expect(await state(ids[1]!)).toBe('unmatched');
  });
});

describe('credit and debit notes told in words', () => {
  it('never become a bank payment', async () => {
    await newClient('Note Co');
    const id = await send('credit note given to Arun Stores 400');
    expect(await approve(id)).toMatch(/^not posted: A credit or debit note moves no money/);
  });
  it('a 2B row without a GSTIN agrees by number and name; another GSTIN does not', () => {
    expect(gstinAgrees('33AAGCB7383J1ZF', '')).toBe(true);
    expect(gstinAgrees('33AAGCB7383J1ZF', '33AAGCB7383J1ZF')).toBe(true);
    expect(gstinAgrees('33AAGCB7383J1ZF', '29AAGCB7383J1ZF')).toBe(false);
  });
});

describe('11. rent', () => {
  it('received is income, paid is expense', async () => {
    await newClient('Rent Co');
    expect(await text('Paid 12000 for office rent hdfc')).toBe(`payment | Cr ${HDFC} 12000 | Dr Rent 12000`);
    expect(await text('rent received 9000 from tenant Babu hdfc')).toBe(`receipt | Cr Rent Received 9000 | Dr ${HDFC} 9000`);
    expect(await closing('Rent')).toBe(12000);
  });
});

describe('GST limitations', () => {
  it('reverse charge: tax not printed is still owed, and its payment clears it', async () => {
    await newClient('Rcm Co', '33AAGCB7383J1ZF');
    const id = await bill('purchase', 'KPN Freight Carriers', 20000, 0, { rcm: true, narration: 'lorry freight' });
    expect(await voucher(id)).toBe('purchase | Cr GST Payable on Reverse Charge 1000 | Cr KPN Freight Carriers 20000 | Dr Input CGST 500 | Dr Input SGST 500 | Dr Purchases 20000');
    expect(await text('paid gst on reverse charge 1000 hdfc', '20')).toBe(`payment | Cr ${HDFC} 1000 | Dr GST Payable on Reverse Charge 1000`);
    expect(await closing('GST Payable on Reverse Charge')).toBe(0);
    expect(await text('paid gst on reverse charge 400 hdfc', '21')).toMatch(/^not posted/);
    expect(await voucher(await bill('purchase', 'Guard Force', 9000, 0, { rcm: true, narration: 'manpower' }))).toMatch(/^not posted: .*enter the GST/);
  });
  it('a challan for exactly the reverse-charge tax settles it', async () => {
    await newClient('Challan Co', '33AAGCB7383J1ZF');
    await bill('purchase', 'KPN Freight Carriers', 20000, 1000, { rcm: true, total: 20000, narration: 'freight' });
    const [t] = await withFirm(firmId, (tx) => tx.insert(transactions).values({
      firmId, clientId: g.clientId, shortId: randomUUID().slice(0, 8), amountPaise: P(1000), txnAt: new Date('2026-10-20T06:30:00Z'), direction: 'outflow', provider: 'other', txnStatus: 'success', source: 'statement', reviewState: 'auto_approved',
      payMode: 'unknown', accountId: bank, narration: 'GST CHALLAN PMT06', category: 'tax_gst', valueSources: { amount: 'statement', date: 'statement' },
    } as any).returning());
    await sync();
    expect(await voucher(t!.id)).toBe(`payment | Cr ${HDFC} 1000 | Dr GST Payable on Reverse Charge 1000`);
  });
  it('credit on hold is released once when a later 2B allows it, and the return compares with Books', async () => {
    await newClient('Hold Co');
    const ids = [await bill('purchase', 'Late Filer', 10000, 1800, { billNo: 'H-1', narration: 'bolts' }), await bill('purchase', 'City Autos', 500000, 140000, { asset: 'Maruti Swift Car' })];
    await AGST.postItcHold(firmId, g.clientId, [{ billNo: 'H-1', party: 'Late Filer', date: '2026-10-10', igstPaise: 0, cgstPaise: 90000, sgstPaise: 90000 }]);
    expect(await AGST.booksItc(firmId, g.clientId, '2026-10-01', '2026-10-31', ids)).toEqual({ igstPaise: 0, cgstPaise: 0, sgstPaise: 0 });
    const free = [{ billNo: 'H-1', party: 'Late Filer', taxPaise: 180000 }];
    expect(await AGST.releaseItcHold(firmId, g.clientId, [{ ...free[0]!, taxPaise: 90000 }], '2026-11-30')).toMatch(/left on hold/);
    expect(await AGST.releaseItcHold(firmId, g.clientId, free, '2026-11-30')).toMatch(/released from hold for H-1/);
    expect(await AGST.releaseItcHold(firmId, g.clientId, free, '2026-11-30')).toBe('');
    expect(await AGST.booksItc(firmId, g.clientId, '2026-10-01', '2026-10-31', ids)).toMatchObject({ cgstPaise: 0 });
    expect(await AGST.booksItc(firmId, g.clientId, '2026-11-01', '2026-11-30', [])).toEqual({ igstPaise: 0, cgstPaise: 90000, sgstPaise: 90000 });
    expect(await AGST.itcOnHoldBills(firmId, g.clientId)).toEqual([]);
    await healthy();
  });
  it('a restaurant charging 5% claims no input credit; one charging 18% does', async () => {
    await newClient('Annapoorna Restaurant');
    await bill('sale', 'Event Co', 10000, 500, { narration: 'food supplied' });
    expect(await voucher(await bill('purchase', 'Gas Agency', 5000, 900, { narration: 'cylinders' }))).toBe('purchase | Cr Gas Agency 5900 | Dr Purchases 5900');
    await newClient('Grand Hotel');
    await bill('sale', 'Event Co', 10000, 1800, { narration: 'banquet' });
    expect(await voucher(await bill('purchase', 'Gas Agency', 5000, 900, { narration: 'cylinders' }))).toContain('Dr Input CGST 450');
  });
  it('a bad debt recovered is money in, in the Ledger as in Books', async () => {
    await newClient('Recovery Co');
    const id = await send('bad debts recovered from Kumar Stores 4000 cash');
    expect(await voucher(id)).toBe('receipt | Cr Bad Debts Recovered 4000 | Dr Cash 4000');
    expect(await entry(id)).toMatchObject({ direction: 'inflow', billKind: null });
  });
});

describe('vouchers already in Books', () => {
  it('are listed for checking and never changed, however the balances move', async () => {
    await newClient('History Co');
    await text('outstanding salary 7000', '01');
    const paid = await send('salary paid 18000 to Suresh hdfc', '05');
    const before = (await posting(paid))!;
    await text('outstanding salary 2000', '06');
    await sync(); await sync();
    expect((await posting(paid))!.voucherId).toBe(before.voucherId);
    const co = await company();
    await inBooks(async (s) => {
      const gr = await PAY.prisma.bookkeepingGroup.findFirst({ where: { tallyCompanyId: co, name: 'Indirect Expenses' } });
      const bad = await LED.create(s, co, { name: 'Against Vs', groupId: gr.id });
      const cash = await PAY.prisma.bookkeepingLedger.findFirst({ where: { tallyCompanyId: co, name: HDFC } });
      await POST.postVoucher(co, { voucherTypeCode: 'payment', date: '2026-10-09', narration: 'old', entries: [{ ledgerId: bad.id, entryType: 'dr', amountPaise: 100 }, { ledgerId: cash.id, entryType: 'cr', amountPaise: 100 }] }, 'x');
    });
    const found = await inBooks(() => CHECK.vouchersToCheck(co)) as any[];
    expect(found).toHaveLength(1);
    expect(found[0].why).toMatch(/Against Vs/);
  });
});

describe('a thing bought to keep', () => {
  const paid = async (rs: number, narration: string) => (await withFirm(firmId, (tx) => tx.insert(transactions).values({
    firmId, clientId: g.clientId, shortId: randomUUID().slice(0, 8), source: 'manual', amountPaise: P(rs), txnAt: new Date('2026-10-12T06:30:00Z'), direction: 'outflow', txnStatus: 'success',
    payMode: 'bank_transfer', accountId: bank, reviewState: 'auto_approved', narration, partyName: 'Kumar Systems', overallConfidence: 0.95,
  }).returning()))[0]!.id;
  it('is a fixed asset, in one ledger; a small one and its repair are costs', async () => {
    await newClient('Meena Textiles');
    const ids = [await paid(45000, 'laptop purchase'), await paid(38000, 'bought new laptops'), await paid(900, 'chair purchase'), await paid(6000, 'laptop repair')];
    await sync();
    const got = await Promise.all(ids.map(voucher));
    expect(got[0]).toContain('Dr Laptop 45000');
    expect(got[1]).toContain('Dr Laptop 38000');
    expect(got[3]).toContain('Dr Repairs & Maintenance 6000');
    const under = await withFirm(firmId, (tx) => tx.execute(sql`select l.name, gr.name as grp from de_ledgers l join de_groups gr on gr.id = l.group_id join de_companies c on c.id = l.company_id where c.client_id = ${g.clientId}`)) as unknown as { name: string; grp: string }[];
    expect(under.filter((l) => l.grp === 'Fixed Assets').map((l) => l.name)).toEqual(['Laptop']);
  });
  it('is goods for a shop that trades in it', async () => {
    await newClient('Covai Laptop World');
    const id = await paid(45000, 'laptop purchase');
    await sync();
    expect(await voucher(id)).toContain('Dr Purchases 45000');
  });
});
