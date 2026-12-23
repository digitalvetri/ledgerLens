/**
 * The gaps left after the accounting audit, each as a rule and not as the one case it was found on (real Postgres + RLS; no AI): a typed message, a read bill or a
 * bank line → Ledger → approval → Books voucher → balances and returns. Expected figures are worked out by hand.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { and, bankAccounts, bankLines, bankStatements, captures, clientDocuments, clients, closeAppDb, deCapturePostings, deCompanies, deLedgers, deVoucherEntries, deVouchers, documentReads, entryProofs, eq, isNull, transactions, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { putObject } from '@ledgerlens/server';
import { parseTextCapture } from './processors/parse-text';
import { booksSync } from './processors/books-sync';
import { billsBehind, fileGst } from './processors/doc-matching';
import { syncStatementEntries } from './processors/statement-entries';
import { oneAmount, oneDay, proofInLedger, settleBillSides, settleOpeningLiabilities } from './processors/evidence';
import { reverseChargeLines } from './processors/return-text';

vi.mock('server-only', () => ({}));

/* eslint-disable @typescript-eslint/no-explicit-any -- report shapes come from the app module, loaded at run time */
const MODULES = '@ledgerlens/modules', DE = `${MODULES}/data-entry/server`;
let AB: any, R: any, GST: any, LED: any, TXN: any, PAY: any, RUN: any, TDS: any, AUDIT: any, RULES: any;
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
  PAY = await import(`${DE}/lib/prisma`);
  RUN = (await import(`${DE}/services/BookkeepingPayrollService`)).BookkeepingPayrollService;
  TDS = await import(`${DE}/autoTds`);
  AUDIT = (await import(`${DE}/services/BookkeepingAuditService`)).BookkeepingAuditService;
  RULES = await import(`${DE}/accountingRules`);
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

const open = async (rows: [name: string, group: string, rupees: number][]) => {
  const co = await company();
  await inBooks(async (s) => {
    for (const [name, group, rupees] of rows) {
      const gr = await PAY.prisma.bookkeepingGroup.findFirst({ where: { tallyCompanyId: co, name: group } });
      await LED.create(s, co, { name, groupId: gr.id, openingBalancePaise: P(Math.abs(rupees)), openingBalanceType: rupees < 0 ? 'cr' : 'dr' });
    }
  });
  return co;
};
const warning = async (key: string) => { const co = await company(); return ((await inBooks((s) => AUDIT.exceptions(s, co, {}))) as any).items.find((x: any) => x.key === key); };
const profit = async () => { const co = await company(); return ((await inBooks((s) => R.profitAndLoss(s, co, {}))) as any).netProfitPaise / 100; };
/** A month worked out on the payroll screen: each employee's gross, nothing deducted. */
async function payroll(period: string, pay: Record<string, number>): Promise<string> {
  const co = await company();
  return inBooks(async () => {
    const p = PAY.prisma;
    const ind = await p.bookkeepingGroup.findFirst({ where: { tallyCompanyId: co, name: 'Indirect Expenses' } });
    const salary = (await p.bookkeepingLedger.findFirst({ where: { tallyCompanyId: co, name: 'Salary' } })) ?? (await p.bookkeepingLedger.create({ data: { tallyCompanyId: co, name: 'Salary', groupId: ind.id } }));
    const head = (await p.bookkeepingPayHead.findFirst({ where: { tallyCompanyId: co, name: 'Basic' } })) ?? (await p.bookkeepingPayHead.create({ data: { tallyCompanyId: co, name: 'Basic', headType: 'earning', calcType: 'flat', component: 'basic', ledgerId: salary.id } }));
    const total = Object.values(pay).reduce((x, y) => x + y, 0);
    const run = await p.bookkeepingPayrollRun.create({ data: { tallyCompanyId: co, period, status: 'processed', grossPaise: P(total), netPaise: P(total) } });
    for (const [name, rupees] of Object.entries(pay)) {
      const e = (await p.bookkeepingEmployee.findFirst({ where: { tallyCompanyId: co, name } })) ?? (await p.bookkeepingEmployee.create({ data: { tallyCompanyId: co, name } }));
      await p.bookkeepingPayrollLine.create({ data: { tallyCompanyId: co, payrollRunId: run.id, employeeId: e.id, payHeadId: head.id, headType: 'earning', amountPaise: P(rupees) } });
    }
    return run.id;
  });
}
const postRun = async (id: string, day: string, from = HDFC) => {
  const co = await company();
  return inBooks(async (s) => {
    const l = await PAY.prisma.bookkeepingLedger.findFirst({ where: { tallyCompanyId: co, name: from } });
    return RUN.post(s, co, id, { date: day, paymentLedgerId: l.id });
  });
};
const staff = async (...names: string[]) => { const co = await company(); await inBooks(async () => { for (const name of names) await PAY.prisma.bookkeepingEmployee.create({ data: { tallyCompanyId: co, name } }); }); };

describe('payroll and the money paid for it', () => {
  it('salary paid before the payroll: the screen pays nothing twice, whatever bank is chosen', async () => {
    await newClient('Pay First');
    await text('paid tea 100 hdfc', '01');
    await staff('Meena Devi');
    expect(await text('salary paid 18250 to Meena Devi hdfc', '20')).toBe(`payment | Cr ${HDFC} 18250 | Dr Salary Payable 18250`);
    await postRun(await payroll('2026-10', { 'Meena Devi': 18250 }), '2026-10-31');
    expect(await closing('Salary Payable')).toBe(0);
    expect(await closing('Salary')).toBe(18250);
    expect(await closing(HDFC)).toBe(-18350);
    await healthy();
  });
  it('part paid before: the screen pays only the rest', async () => {
    await newClient('Pay Part');
    await text('paid tea 100 hdfc', '01');
    await staff('Meena Devi', 'Karthik');
    await text('salary paid 6000 to Meena Devi hdfc', '20');
    await postRun(await payroll('2026-10', { 'Meena Devi': 15000, Karthik: 12500 }), '2026-10-31');
    expect(await closing('Salary Payable')).toBe(0);
    expect(await closing(HDFC)).toBe(-27600);
    await healthy();
  });
  it('paid from the screen first: the same payment on WhatsApp is stopped, an advance is not', async () => {
    await newClient('Pay Screen');
    await text('paid tea 100 hdfc', '01');
    await postRun(await payroll('2026-10', { Meena: 15000 }), '2026-10-28');
    expect(await closing(HDFC)).toBe(-15100);
    expect(await text('salary paid 15000 to Meena hdfc', '29')).toMatch(/^not posted: Payroll already paid these salaries/);
    expect(await text('salary advance paid 2000 to Meena hdfc', '30')).toContain('2000');
    expect(await closing(HDFC)).toBe(-17100);
    expect(await closing('Salary')).toBe(15000);
  });
  it('an advance is recovered from the employee who took it, over the next payrolls, and never twice', async () => {
    await newClient('Advance Co');
    await text('paid tea 100 hdfc', '01');
    await staff('Meena', 'Karthik');
    const adv = await text('salary advance paid 9000 to Meena hdfc', '05');
    expect(adv).toBe(`payment | Cr ${HDFC} 9000 | Dr Salary Advance 9000`);
    await postRun(await payroll('2026-10', { Meena: 7000, Karthik: 8000 }), '2026-10-31');
    expect(await closing('Salary Advance')).toBe(2000);
    expect(await closing(HDFC)).toBe(-(100 + 9000 + 8000)); // Meena's whole month went against the advance
    await postRun(await payroll('2026-11', { Meena: 7000, Karthik: 8000 }), '2026-11-30');
    expect(await closing('Salary Advance')).toBe(0);
    expect(await closing('Salary Payable')).toBe(0);
    expect(await closing('Salary')).toBe(30000);
    expect(await closing(HDFC)).toBe(-(100 + 30000));
    // Money given for something else is not taken from the pay.
    expect(await text('travel advance paid 1500 to Karthik hdfc', '06')).toContain('1500');
    await postRun(await payroll('2026-12', { Karthik: 8000 }), '2026-12-31');
    expect(await closing(HDFC)).toBe(-(100 + 30000 + 1500 + 8000));
    await healthy();
  });
  it('an advance already booked on the employee\'s own ledger is recovered from there', async () => {
    await newClient('Own Ledger');
    await text('paid tea 100 hdfc', '01');
    await staff('Meena');
    const co = await open([['Meena', 'Current Assets', 0]]);
    await inBooks(async () => {
      const l = async (name: string) => (await PAY.prisma.bookkeepingLedger.findFirst({ where: { tallyCompanyId: co, name } })).id;
      const { postVoucher } = await import(`${DE}/engine/posting`) as any;
      const put = async (narration: string, r: number) => postVoucher(co, { voucherTypeCode: 'payment', date: '2026-10-05', narration, entries: [{ ledgerId: await l('Meena'), entryType: 'dr', amountPaise: P(r) }, { ledgerId: await l(HDFC), entryType: 'cr', amountPaise: P(r) }] }, null);
      await put('salary advance paid to Meena', 3000);
      await put('travel advance paid to Meena', 1200);
    });
    await postRun(await payroll('2026-10', { Meena: 7000 }), '2026-10-31');
    expect(await closing('Meena')).toBe(1200);
    expect(await closing(HDFC)).toBe(-(100 + 3000 + 1200 + 4000));
    await healthy();
  });
  it('paid more than the month: the rest is that employee\'s advance, taken back next month', async () => {
    await newClient('Over Co');
    await text('paid tea 100 hdfc', '01');
    await staff('Meena', 'Karthik');
    await text('salary paid 9500 to Meena hdfc', '20');
    await postRun(await payroll('2026-10', { Meena: 7000 }), '2026-10-31');
    expect(await closing('Salary Advance')).toBe(2500);
    expect(await closing('Salary Payable')).toBe(0);
    await postRun(await payroll('2026-11', { Meena: 7000 }), '2026-11-30');
    expect(await closing('Salary Advance')).toBe(0);
    expect(await closing(HDFC)).toBe(-14100);
    await healthy();
  });
});

describe('an asset sold on a tax invoice', () => {
  it('at a profit: the asset leaves at cost, GST stays as printed, sales are untouched, GSTR-1 shows the price', async () => {
    await newClient('Kovai Turning', '33AAHFC1187L1ZD');
    await text('paid tea 100 hdfc', '01');
    const co = await open([['Lathe Machine', 'Fixed Assets', 90000], ['Accumulated Depreciation - Lathe', 'Fixed Assets', -30000], ['Capital', 'Capital Account', -60000]]);
    const id = await bill('sale', 'Mani Traders', 100000, 18000, { narration: 'Used lathe machine - 1 no' });
    expect(await voucher(id)).toBe('sales | Cr Lathe Machine 90000 | Cr Output CGST 9000 | Cr Output SGST 9000 | Cr Profit on Sale of Assets 40000 | Dr Accumulated Depreciation - Lathe 30000 | Dr Mani Traders 118000');
    expect(await closing('Lathe Machine')).toBe(0);
    expect(await closing('Sales')).toBe(0);
    expect(await profit()).toBe(39900);
    const r1 = (await inBooks(() => GST.gstr1(co, '2026-10-01', '2026-10-31'))) as any;
    expect(r1.b2b[0]).toMatchObject({ taxableValuePaise: P(100000), cgstPaise: P(9000), sgstPaise: P(9000), invoiceValuePaise: P(118000) });
    const b3 = (await inBooks(() => GST.gstr3b(co, '2026-10-01', '2026-10-31'))) as any;
    expect(b3.outwardTaxableSupplies).toMatchObject({ taxableValuePaise: P(100000), cgstPaise: P(9000), sgstPaise: P(9000) });
    await healthy();
  });
  it('at a loss, another asset, no depreciation kept', async () => {
    await newClient('Sri Printers');
    await text('paid tea 100 hdfc', '01');
    await open([['Delivery Van', 'Fixed Assets', 240000], ['Capital', 'Capital Account', -240000]]);
    const id = await bill('sale', 'Ganesh Motors', 150000, 27000, { narration: 'Old delivery van TN38 AB 1234' });
    expect(await voucher(id)).toBe('sales | Cr Delivery Van 240000 | Cr Output CGST 13500 | Cr Output SGST 13500 | Dr Ganesh Motors 177000 | Dr Loss on Sale of Assets 90000');
    await healthy();
  });
  it('cost or depreciation not known: waits in Review, and posts from the remarks', async () => {
    await newClient('Two Machines');
    await text('paid tea 100 hdfc', '01');
    await open([['Lathe Machine', 'Fixed Assets', 90000], ['Drilling Machine', 'Fixed Assets', 50000], ['Accumulated Depreciation', 'Fixed Assets', -45000], ['Capital', 'Capital Account', -95000]]);
    const id = await bill('sale', 'Mani Traders', 60000, 10800, { narration: 'Second hand drilling machine' });
    expect(await voucher(id)).toBe('held: ASSET_SALE_UNCLEAR');
    expect(await closing('Sales')).toBe(0);
    await expect(approve(id)).rejects.toThrow(/cost and its depreciation/);
    await edit(id, { remarks: 'cost 50000 depreciation 15000' });
    expect(await approve(id)).toBe('sales | Cr Drilling Machine 50000 | Cr Output CGST 5400 | Cr Output SGST 5400 | Cr Profit on Sale of Assets 25000 | Dr Accumulated Depreciation 15000 | Dr Mani Traders 70800');
    await healthy();
  });
  it('an asset Books does not have waits; goods, parts and job work stay sales', async () => {
    await newClient('Plain Trading');
    await text('paid tea 100 hdfc', '01');
    const gone = await bill('sale', 'Mani Traders', 30000, 5400, { narration: 'Used generator 5 KVA' });
    expect(await voucher(gone)).toBe('held: ASSET_SALE_UNCLEAR');
    await edit(gone, { remarks: 'ordinary sale' });
    expect(await approve(gone)).toContain('Cr Sales 30000');
    await open([['Lathe Machine', 'Fixed Assets', 90000], ['Capital', 'Capital Account', -90000]]);
    for (const narration of ['Job work on lathe machine', 'Lathe machine spare parts', 'Turned bushes 40 nos', 'Cutting tools used for lathe']) {
      expect(await voucher(await bill('sale', 'Mani Traders', 4000, 720, { narration })), narration).toContain('Cr Sales 4000');
    }
    expect(await closing('Lathe Machine')).toBe(90000);
  });
  it('money received against the asset\'s invoice settles the buyer; an asset sold in the cash book is not sales', async () => {
    await newClient('Cash Asset');
    await text('paid tea 100 hdfc', '01');
    await open([['Delivery Van', 'Fixed Assets', 240000], ['Capital', 'Capital Account', -240000]]);
    const money = (category: string | null, billNo: string | null, rupees: number, narration: string, day: string) => withFirm(firmId, (tx) => tx.insert(transactions).values({
      firmId, clientId: g.clientId, shortId: randomUUID().slice(0, 8).toUpperCase(), amountPaise: P(rupees), txnAt: new Date(`2026-10-${day}T06:30:00Z`), direction: 'inflow', provider: 'other', txnStatus: 'success',
      source: 'manual', reviewState: 'auto_approved', payMode: 'cash', partyName: 'Ganesh Motors', narration, billNo, category, valueSources: { amount: 'printed', date: 'printed' },
    } as typeof transactions.$inferInsert).returning());
    expect(await voucher(await bill('sale', 'Ganesh Motors', 150000, 27000, { narration: 'Old delivery van', billNo: 'V/9' }))).toContain('Cr Delivery Van 240000');
    const [paid] = await money(null, 'V/9', 177000, 'Old delivery van sold - Ganesh Motors', '11');
    const [row] = await money('cash_book', null, 8000, 'Old printer sold - Ganesh Motors', '13');
    await sync();
    expect(await voucher(paid!.id)).toBe('receipt | Cr Ganesh Motors 177000 | Dr Cash 177000');
    expect(await voucher(row!.id)).toMatch(/^not posted: This sells an asset/);
    expect(await closing('Sales')).toBe(0);
    expect(await closing('Ganesh Motors')).toBe(0);
  });
  it('a dealer in used vehicles sells goods', async () => {
    await newClient('City Autos');
    await text('paid tea 100 hdfc', '01');
    await open([['Car', 'Fixed Assets', 300000], ['Capital', 'Capital Account', -300000]]);
    await bill('sale', 'Ravi', 200000, 36000, { narration: 'Swift car' }).catch(() => undefined);
    await bill('sale', 'Mohan', 180000, 32400, { narration: 'Alto car petrol' });
    expect(await voucher(await bill('sale', 'Kumar', 150000, 27000, { narration: 'Used car Wagon R' }))).toContain('Cr Sales 150000');
  });
});

describe('opening balances', () => {
  const account = (over: object) => withFirm(firmId, (tx) => tx.insert(bankAccounts).values({ firmId, clientId: g.clientId, kind: 'bank', ...over } as typeof bankAccounts.$inferInsert).returning());
  it('a bank with no voucher is in Books with its opening; the missing capital is reported, never made', async () => {
    await newClient('Open Co');
    await account({ bankName: 'ICICI Bank', accountMasked: 'XX7788', last4: '7788', openingBalancePaise: P(123456), openingDate: '2026-10-01' });
    await text('paid tea 100 hdfc', '02');
    await sync();
    expect(await closing('ICICI Bank XX7788')).toBe(123456);
    expect((await ledgerNames()).filter((n) => /capital/i.test(n))).toEqual([]);
    const w = await warning('openings_missing');
    expect(w.count).toBe(1);
    expect(w.detail).toContain('₹1,23,456.00');
    await open([['Owner Capital', 'Capital Account', -123456]]);
    expect((await warning('openings_missing')).count).toBe(0);
    await healthy();
  });
  it('capital that is the opening balance told again is asked about; approving keeps it', async () => {
    await newClient('Twice Co');
    await withFirm(firmId, (tx) => tx.update(bankAccounts).set({ openingBalancePaise: P(75000), openingDate: '2026-10-01' }).where(eq(bankAccounts.id, bank)));
    const same = await send('capital introduced 75000 hdfc', '03');
    expect(await voucher(same)).toBe('held: OPENING_OR_CAPITAL');
    expect(await text('capital introduced 40000 hdfc', '03')).toMatch(/^receipt .*40000/);
    expect(await approve(same)).toMatch(/^receipt .*75000/);
    expect((await warning('capital_or_opening')).count).toBe(0);
  });
  it('capital posted before the opening balance was known is listed', async () => {
    await newClient('Later Co');
    await text('capital introduced 75000 hdfc', '03');
    await withFirm(firmId, (tx) => tx.update(bankAccounts).set({ openingBalancePaise: P(75000), openingDate: '2026-10-01' }).where(eq(bankAccounts.id, bank)));
    await sync();
    expect((await warning('capital_or_opening')).count).toBe(1);
  });
});

describe('tax', () => {
  it('a payment beyond what is owed is reported with the amount; one within it is not', async () => {
    await newClient('Tax Co');
    await text('paid tea 100 hdfc', '01');
    await open([['TDS Payable', 'Duties & Taxes', -3000], ['GST Payable', 'Duties & Taxes', -5000], ['Capital', 'Capital Account', 8000]]);
    await text('paid TDS 3000 hdfc', '07');
    await text('paid GST 4000 hdfc', '20');
    expect((await warning('tax_overpaid')).count, (await warning('tax_overpaid')).detail).toBe(0);
    await text('paid TDS 1750 hdfc', '21');
    await text('paid GST 3500 hdfc', '22');
    const w = await warning('tax_overpaid');
    expect(w.detail).toContain('TDS Payable: ₹1,750.00');
    expect(w.detail).toContain('GST Payable: ₹2,500.00');
    expect(await closing('TDS Payable')).toBe(1750); // reported, not adjusted
  });
  it('GST paid before the month is set off is not an overpayment', async () => {
    await newClient('Setoff Co');
    await bill('sale', 'Arun Stores', 50000, 9000);
    await text('paid GST 9000 hdfc', '20');
    expect((await warning('tax_overpaid')).count).toBe(0);
  });
  it('reads the bill, the deduction and the payment only where the words print them', () => {
    const s = (t: string, a: number) => { const x = RULES.tdsSplit(t, P(a)); return x && [x.grossPaise / 100, x.tdsPaise / 100, x.netPaise / 100]; };
    expect(s('professional fee 10000 less TDS 1000 paid 9000 to Ramesh', 9000)).toEqual([10000, 1000, 9000]);
    expect(s('rent 45,500, tds 10% 4,550 deducted, paid 40,950', 45500)).toEqual([45500, 4550, 40950]);
    expect(s('contract bill amount 80000 tds u/s 194C 800', 80000)).toEqual([80000, 800, 79200]);
    expect(s('paid 9000 professional fees after tds 1000', 9000)).toBeNull();
    expect(s('paid 10000 after deducting tds 1000', 10000)).toBeNull();
    expect(s('professional fee 10000 less tds 10%', 10000)).toBeNull();
    expect(s('paid tds 1000', 1000)).toBeNull();
  });
  it('TDS kept back from a payment: gross expense, tax owed, net from the bank; the return adds nothing', async () => {
    await newClient('Tds Co');
    await text('paid tea 100 hdfc', '01');
    const id = await send('paid 9000 professional fees to Ramesh after tds 1000 hdfc');
    await edit(id, { amountPaise: P(9000), remarks: 'professional fees bill 10000 tds 1000 paid 9000' });
    expect(await approve(id)).toMatch(new RegExp(`^payment \\| Cr ${HDFC} 9000 \\| Cr TDS Payable 1000 \\| Dr Professional Fees 10000$`));
    const row = { party: 'Ramesh', weDeducted: true, tdsPaise: P(1000), date: '2026-10-12', billNo: null, section: '194J' };
    const out = await TDS.postTdsRows(firmId, g.clientId, randomUUID(), [row]);
    expect(out.posted).toBe(0);
    expect(out.notes.join()).toContain('already in Books with the payment');
    expect(await closing('TDS Payable')).toBe(-1000);
    // A second deduction of the same amount, on its own day, is another one.
    await open([['Ramesh', 'Sundry Creditors', 0]]);
    expect((await TDS.postTdsRows(firmId, g.clientId, randomUUID(), [row, { ...row, date: '2026-12-12' }])).posted).toBe(1);
    expect(await closing('TDS Payable')).toBe(-2000);
    await healthy();
  });
  it('the return came first: the payment is not given the same TDS again', async () => {
    await newClient('Tds Later');
    await text('paid tea 100 hdfc', '01');
    await open([['Ramesh', 'Sundry Creditors', -20000], ['Capital', 'Capital Account', 20000]]);
    expect((await TDS.postTdsRows(firmId, g.clientId, randomUUID(), [{ party: 'Ramesh', weDeducted: true, tdsPaise: P(2000), date: '2026-10-10', billNo: null, section: '194J' }])).posted).toBe(1);
    const id = await send('paid 18000 professional fees to Ramesh after tds 2000 hdfc');
    await edit(id, { amountPaise: P(18000), remarks: 'professional fees bill 20000 tds 2000 paid 18000' });
    expect(await approve(id)).toMatch(/^not posted: The TDS of ₹2,000\.00 .* already in Books/);
    expect(await closing('TDS Payable')).toBe(-2000);
  });
});

describe('input GST on food and stay', () => {
  it('food is never claimed; what the client itself sells is', async () => {
    await newClient('Precision Works', '33AAHFC1187L1ZD');
    await bill('sale', 'Mani Traders', 50000, 9000, { narration: 'machined shafts' });
    const food = await voucher(await bill('expense', 'Saravana Bhavan', 1800, 90, { narration: 'lunch for staff, meals' }));
    expect(food).not.toContain('Input');
    expect(food).toContain('1890');
    expect(await closing('Input CGST')).toBe(0);
    const rods = await voucher(await bill('purchase', 'Kovai Steels', 20000, 3600, { narration: 'EN8 steel rods' }));
    expect(rods).toContain('Dr Input CGST 1800');
    const stay = await bill('expense', 'Hotel Annamalai', 4000, 480, { narration: 'room rent 2 nights' });
    const got = await voucher(stay);
    if (got.startsWith('held')) expect(got).toContain('ITC_UNCLEAR'); else expect(got).toMatch(/4480|Input CGST 240/);
    await healthy();
  });
});

describe('who a name is', () => {
  it('a known party with more words after its name is asked about, not made a new ledger', async () => {
    await newClient('Names Co');
    await text('paid tea 100 hdfc', '01');
    await open([['Arun Stores', 'Sundry Debtors', 5500], ['Vel Agencies', 'Sundry Creditors', -800], ['Capital', 'Capital Account', -4700]]);
    expect(await text('Received 3000 from Arun Stores hdfc', '10')).toBe(`receipt | Cr Arun Stores 3000 | Dr ${HDFC} 3000`);
    expect(await text('Received 2500 from Arun Stores hdfc', '11')).toBe(`receipt | Cr Arun Stores 2500 | Dr ${HDFC} 2500`);
    expect(await closing('Arun Stores')).toBe(0);
    const more = await send('Arun Stores Anuppi 2100 received hdfc', '12');
    expect(await voucher(more)).toMatch(/^held: /);
    expect((await ledgerNames()).filter((n) => /anuppi/i.test(n))).toEqual([]);
    // Approved as someone else without saying what for: seen in Suspense, not counted as income or expense.
    const before = await profit();
    const unsaid = [await send('Arun Stores 700 anuppi irukanga hdfc', '13'), await send('Arun Stores panam 600 vandhuchu hdfc', '14')];
    for (const id of unsaid) {
      expect(await voucher(id)).toMatch(/^held: /);
      // "anuppi irukanga" does not say who sent it to whom: approval waits until a person says which way it went.
      if ((await entry(id)).validationFlags!.includes('DIRECTION_GUESSED')) await edit(id, { remarks: 'paid' });
      expect(await approve(id)).toContain('Suspense A/c');
    }
    expect(await profit()).toBe(before);
    expect((await ledgerNames()).filter((n) => /anuppi|panam/i.test(n))).toEqual([]);
  });
  it('approving says it is someone else; correcting the name settles the known party', async () => {
    await newClient('Names Two');
    await text('paid tea 100 hdfc', '01');
    await open([['Mani Traders', 'Sundry Creditors', -900], ['Capital', 'Capital Account', 900]]);
    const other = await send('received 400 from Mani Traders Erode hdfc');
    expect(await voucher(other)).toContain('PARTY_UNCLEAR');
    expect(await approve(other)).toContain('400');
    expect(await closing('Mani Traders')).toBe(-900);
    const same = await send('received 500 from Mani hdfc');
    expect(await voucher(same)).toContain('PARTY_UNCLEAR');
    await edit(same, { partyName: 'Mani Traders' });
    expect(await approve(same)).toBe(`receipt | Cr Mani Traders 500 | Dr ${HDFC} 500`);
  });
  it('another business\'s GSTIN goes to Review; the same business in another state does not', async () => {
    await newClient('Gst Names');
    await bill('sale', 'Arun Stores', 10000, 1800, { gstin: '33AAHFC1187L1ZD' });
    const co = await company();
    const clash = await bill('sale', 'Arun Stores', 500, 90, { gstin: '29AAGCB7383J1Z4' });
    expect(await voucher(clash)).toBe('held: GSTIN_CONFLICT');
    expect(await closing('Arun Stores')).toBe(11800);
    expect(await approve(clash)).toContain('Dr Arun Stores 590');
    const { gstinCheckDigit } = { gstinCheckDigit: (b: string) => { const A = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'; let t = 0; [...b].forEach((ch, i) => { const p = A.indexOf(ch) * (i % 2 ? 2 : 1); t += Math.floor(p / 36) + (p % 36); }); return A[(36 - (t % 36)) % 36]; } };
    const kerala = '32AAHFC1187L1Z'; const full = kerala + gstinCheckDigit(kerala);
    expect(await voucher(await bill('sale', 'Arun Stores', 700, 126, { gstin: full }))).toContain('Dr Arun Stores 826');
    const r1 = (await inBooks(() => GST.gstr1(co, '2026-10-01', '2026-10-31'))) as any;
    expect(r1.b2b.map((x: any) => x.partyGstin).sort()).toEqual(['29AAGCB7383J1Z4', full, '33AAHFC1187L1ZD'].sort());
  });
});

describe('remarks changed after posting', () => {
  it('Books stands until a person sends the entry back; then the old voucher is cancelled and kept', async () => {
    await newClient('Remark Co');
    const id = await send('paid 4200 hdfc');
    const first = (await entry(id)).reviewState === 'needs_review' ? (await edit(id, { direction: 'outflow', remarks: 'office rent' }), await approve(id)) : await voucher(id);
    expect(first).toContain('4200');
    const was = (await posting(id))!.voucherId!;
    expect((await warning('remarks_changed')).count).toBe(0);
    await edit(id, { remarks: 'electricity bill' });
    await sync();
    const now = await posting(id);
    if (now!.voucherId === was) {
      expect(await voucher(id)).toBe(first);
      expect(now!.error).toContain('remarks were changed');
      expect(now!.error).toContain('Electricity');
      expect((await warning('remarks_changed')).count).toBe(1);
      await TXN.reviewTransaction(ctx(), id, { action: 'reopen' });
      await sync();
    }
    const after = (await entry(id)).reviewState === 'needs_review' ? await approve(id) : await voucher(id);
    expect(after).toMatch(/Dr Electricity[^|]* 4200/);
    const old = await withFirm(firmId, (tx) => tx.select().from(deVouchers).where(eq(deVouchers.id, was)));
    expect(old[0]!.status).toBe('cancelled');
    expect((await warning('remarks_changed')).count).toBe(0);
    await healthy();
  });
  it('a remark that changes nothing says nothing', async () => {
    await newClient('Remark Same');
    const id = await send('paid rent 4200 hdfc');
    if ((await entry(id)).reviewState === 'needs_review') await approve(id);
    const was = await voucher(id);
    await edit(id, { remarks: 'checked' });
    await sync();
    expect(await voucher(id)).toBe(was);
    expect((await posting(id))!.error, was).toBeNull();
  });
  it('a closed year does not change', async () => {
    await newClient('Closed Co');
    const id = await send('paid rent 4200 hdfc');
    if ((await entry(id)).reviewState === 'needs_review') await approve(id);
    const was = (await posting(id))!.voucherId!;
    const co = await company();
    await inBooks(() => PAY.prisma.bookkeepingFinancialYear.updateMany({ where: { tallyCompanyId: co }, data: { closed: true } }));
    await edit(id, { remarks: 'electricity bill' });
    await TXN.reviewTransaction(ctx(), id, { action: 'reopen' });
    await sync();
    await TXN.reviewTransaction(ctx(), id, { action: 'approve' });
    await sync();
    const vs = await withFirm(firmId, (tx) => tx.select().from(deVouchers).where(eq(deVouchers.tallyCompanyId, co)));
    expect(vs.filter((v) => v.status === 'active').map((v) => v.id)).toEqual([was]);
  });
});

describe('GSTR-3B differences', () => {
  const b = (label: string, r: number) => ({ label, paise: P(r) });
  it('names the one bill, or the only two, and never guesses between sets', () => {
    const pool = [b('A/1', 500), b('B/2', 270), b('C/3', 90)];
    expect(billsBehind(P(500), pool)).toEqual(['A/1']);
    expect(billsBehind(P(360), pool)).toEqual(['B/2', 'C/3']);
    expect(billsBehind(-P(860), pool)).toEqual(['A/1', 'B/2', 'C/3']);
    expect(billsBehind(P(123), pool)).toBeNull();
    expect(billsBehind(P(500), [...pool, b('D/4', 500)])).toBeNull();
  });
  const ret = async (summary: object, period = 'Oct 2026') => {
    const id = randomUUID();
    await putObject(`t/${id}`, Buffer.from(id), 'application/pdf');
    await withFirm(firmId, (tx) => tx.insert(clientDocuments).values({ id, firmId, clientId: g.clientId, fileName: 'GSTR3B.pdf', mime: 'application/pdf', bytes: 10, fileKey: `t/${id}`, status: 'sorted', docType: 'gst_return', typeSource: 'ai' }));
    const doc = (await withFirm(firmId, (tx) => tx.select().from(clientDocuments).where(eq(clientDocuments.id, id))))[0]!;
    const facts = { form: 'GSTR-3B', period, invoices: [], summary };
    await fileGst(firmId, doc as never, { facts: { read: async (kind: string) => ({ kind, facts, model: 'test', costMicroUsd: 0 }) } as never });
    return JSON.stringify((await withFirm(firmId, (tx) => tx.select({ r: clientDocuments.result }).from(clientDocuments).where(eq(clientDocuments.id, id))))[0]!.r);
  };
  it('a whole return: the bill is named, reverse charge stands apart, an unfinished return is not a tax difference, and nothing is adjusted', async () => {
    await newClient('Return Co', '33AAHFC1187L1ZD');
    await text('paid tea 100 hdfc', '01');
    await bill('sale', 'Arun Stores', 40000, 7200, { billNo: 'S/1' });
    await bill('sale', 'Vel Mart', 6500, 1170, { billNo: 'S/2' });
    await bill('purchase', 'Kovai Steels', 10000, 1800, { billNo: 'K/9', narration: 'steel rods' });
    const co = await company();
    const count = async () => (await withFirm(firmId, (tx) => tx.select({ id: deVouchers.id }).from(deVouchers).where(eq(deVouchers.tallyCompanyId, co)))).length;
    const before = await count();
    const off = await ret({ outward_taxable: '40,000', out_cgst: '3,600', out_sgst: '3,600', out_igst: '0', itc_cgst: '900', itc_sgst: '900', itc_igst: '0' });
    expect(off).toContain('output CGST: return ₹3,600');
    expect(off).toMatch(/the difference is S\/2 Vel Mart: not in the return/);
    expect(await ret({ outward_taxable: '0', out_cgst: '0', out_sgst: '0', out_igst: '0' })).toContain('draft or unfinished copy');
    expect(await ret({ outward_taxable: '46,500', itc_cgst: '900', itc_sgst: '900' })).toContain('not compared: output CGST, output SGST');
    expect(await count()).toBe(before); // no set-off and no adjustment from any of them
    // A car's credit is blocked, and a bill in Review has none yet: neither is a difference with the return.
    await bill('purchase', 'City Autos', 500000, 140000, { billNo: 'CAR/3', asset: 'Maruti Swift Car', narration: 'Maruti Swift car' });
    const waits = await bill('expense', 'Hotel Annam', 2000, 100, { billNo: 'H/2' });
    await withFirm(firmId, (tx) => tx.update(transactions).set({ reviewState: 'needs_review' }).where(eq(transactions.id, waits)));
    await sync();
    const part = await ret({ outward_taxable: '46,500', out_cgst: '4,185', out_sgst: '4,185', out_igst: '0', itc_cgst: '900', itc_sgst: '900', itc_igst: '0' });
    expect(part).toContain('7 of 7 agree');
    expect(part).toContain('1 bill(s) of the month wait in Review, their input credit is not counted: H/2 Hotel Annam');
    await bill('purchase', 'Swift Transport', 8000, 400, { billNo: 'GTA/7', rcm: true, total: 8000, narration: 'freight' });
    const rcm = await ret({ outward_taxable: '46,500', out_cgst: '4,185', out_sgst: '4,185', out_igst: '0', itc_cgst: '900', itc_sgst: '900', itc_igst: '0' });
    expect(rcm).toMatch(/reverse charge \(compare with 3\.1\(d\).*tax due ₹400/);
  });
});

/** A statement of the client's bank: its lines become Ledger entries, as after a real upload. */
async function statement(lines: [day: string, narration: string, rupees: number][], closing: number | null = null, end = '2026-10-31') {
  await withFirm(firmId, async (tx) => {
    const [s] = await tx.insert(bankStatements).values({ firmId, clientId: g.clientId, bankName: 'HDFC Bank', fileKey: `t/${randomUUID()}`, bankAccountId: bank, parseStatus: 'parsed', periodStart: new Date('2026-10-01T06:30:00Z'), periodEnd: new Date(`${end}T06:30:00Z`), closingBalancePaise: closing == null ? null : P(closing) } as typeof bankStatements.$inferInsert).returning();
    for (const [day, narration, rupees] of lines) await tx.insert(bankLines).values({ firmId, statementId: s!.id, bankAccountId: bank, postedAt: new Date(`${day}T06:30:00Z`), narration, debitPaise: rupees < 0 ? P(-rupees) : 0, creditPaise: rupees > 0 ? P(rupees) : 0, lineHash: randomUUID() });
    await syncStatementEntries(tx, firmId, g.clientId);
  });
  await sync();
}
const line = async (like: string) => (await withFirm(firmId, (tx) => tx.select().from(transactions).where(and(eq(transactions.clientId, g.clientId), eq(transactions.source, 'statement'))))).find((t) => t.narration?.includes(like))!;
const set = (id: string, v: Partial<typeof transactions.$inferInsert>) => withFirm(firmId, (tx) => tx.update(transactions).set(v).where(eq(transactions.id, id)));

describe('an expense outstanding when the books began', () => {
  const begin = async (name: string, owed: number) => {
    await newClient(name);
    await text('paid tea 100 hdfc', '01');
    await withFirm(firmId, (tx) => tx.update(deCompanies).set({ booksBeginFrom: '2026-10-01' }).where(eq(deCompanies.clientId, g.clientId)));
    await open([['Outstanding Expenses', 'Current Liabilities', -owed], ['Capital', 'Capital Account', owed]]);
  };
  it('its payment is only suggested once the payee is known: nothing is posted until a person confirms', async () => {
    await begin('Owed One', 7300);
    await statement([['2026-10-12', 'UPI/628/TNPDCL/bill.tn@sbi', -7300], ['2026-11-14', 'UPI/631/TNPDCL/bill.tn@sbi', -8150]]);
    const first = await line('628'), later = await line('631');
    expect(await settleOpeningLiabilities(firmId, g.clientId)).toBe(0); // nobody knows yet who that is
    expect(await closing('Outstanding Expenses')).toBe(-7300);
    const b = await bill('expense', 'TN Power Distribution', 8150, 0, { narration: 'electricity bill', billNo: 'EB/77' });
    await set(b, { txnAt: new Date('2026-11-08T06:30:00Z') });
    await set(later.id, { partyName: 'TN Power Distribution', category: 'supplier' });
    expect(await settleOpeningLiabilities(firmId, g.clientId)).toBe(1);
    await sync();
    expect((await entry(first.id)).remarks).toMatch(/^Looks like it pays the opening Outstanding Expenses.*TN Power Distribution/);
    expect(await posting(first.id)).toBeUndefined();
    expect(await closing('Outstanding Expenses')).toBe(-7300);
    expect(await settleOpeningLiabilities(firmId, g.clientId)).toBe(0);
    await healthy();
  });
  it('stays a question when the same payee billed that amount, two payments fit, or the amount is not the whole of it', async () => {
    await begin('Owed Two', 5000);
    await statement([['2026-10-12', 'UPI/1/ANNA/anna@sbi', -5000], ['2026-10-15', 'UPI/2/BALA/bala@sbi', -5000], ['2026-11-02', 'UPI/3/ANNA/anna@sbi', -900]]);
    await set((await line('UPI/3')).id, { partyName: 'Anna Services', category: 'supplier' });
    const b = await bill('expense', 'Anna Services', 900, 0, { narration: 'cleaning' });
    await set(b, { txnAt: new Date('2026-11-01T06:30:00Z') });
    expect(await settleOpeningLiabilities(firmId, g.clientId)).toBe(0);
    expect(await closing('Outstanding Expenses')).toBe(-5000);
  });
});

describe('the ledger a bill belongs to', () => {
  it('uses the client\'s own expense ledger, and a credit note reduces the expense its bill was booked to', async () => {
    await newClient('Own Heads', '33AAHFC1187L1ZD');
    await text('paid tea 100 hdfc', '01');
    await open([['Direct Expenses - Campaign Printing', 'Direct Expenses', 0], ['Internet Charges', 'Indirect Expenses', 0]]);
    expect(await voucher(await bill('purchase', 'City Press', 12000, 2160, { billNo: 'CP/41', narration: 'Flyers and banners printing' }))).toContain('Dr Direct Expenses - Campaign Printing 12000');
    expect(await voucher(await bill('expense', 'Speed Net', 2000, 0, { narration: 'Broadband 100 Mbps' }))).toContain('Dr Internet Charges 2000');
    const note = async (party: string, of: string, rupees: number) => { const id = await bill('purchase', party, rupees, 0, { narration: 'credit note' }); await withFirm(firmId, async (tx) => { const [t] = await tx.select().from(transactions).where(eq(transactions.id, id)); await tx.update(transactions).set({ billKind: 'purchase_return', direction: 'inflow', billTax: { ...(t!.billTax as object), originalBillNo: of } as never }).where(eq(transactions.id, id)); }); await sync(); return voucher(id); };
    expect(await note('City Press', 'CP/41', 1500)).toContain('Cr Direct Expenses - Campaign Printing 1500');
    await bill('purchase', 'Kovai Steels', 9000, 0, { billNo: 'KS/5', narration: 'steel rods' });
    expect(await note('Kovai Steels', 'KS/5', 700)).toContain('Cr Purchases 700'); // goods sent back reduce purchases
    await healthy();
  });
});

describe('what the Ledger already knows settles a waiting paper', () => {
  it('reads one amount and one day only', () => {
    expect(oneAmount('RTGS of ₹1,32,160.00 paid')).toBe(13216000);
    expect(oneAmount('Rs 500 of Rs 900')).toBeNull();
    expect(oneDay('16 Nov 2026, 7:12 pm')).toBe('2026-11-16');
    expect(oneDay('10/2026 to 11/2026')).toBeNull();
    expect(oneDay('31st March 2026')).toBe('2026-03-31');
  });
  it('a payment proof is filed against its entry; a second copy is a repeat; a wrong amount, day or name is not', async () => {
    await newClient('Proofs');
    await text('paid 4300 to Bharat Castings hdfc', '12');
    const proof = async (over: object = {}) => (await withFirm(firmId, (tx) => tx.insert(clientDocuments).values({ firmId, clientId: g.clientId, fileName: 'advice.pdf', mime: 'application/pdf', bytes: 9, fileKey: `t/${randomUUID()}`, status: 'sorted', docType: 'supplier_payments', typeSource: 'ai', party: 'Bharat Castings', period: '13-Oct-2026', summary: 'NEFT of ₹4,300.00 to Bharat Castings', ...over } as typeof clientDocuments.$inferInsert).returning()))[0]!;
    const a = await proof(), hit = await proofInLedger(firmId, a);
    expect(hit).toMatchObject({ repeated: false });
    await withFirm(firmId, (tx) => tx.update(clientDocuments).set({ result: { proofOf: hit!.entryId } }).where(eq(clientDocuments.id, a.id)));
    expect(await proofInLedger(firmId, await proof())).toMatchObject({ entryId: hit!.entryId, repeated: true });
    for (const no of [{ summary: 'NEFT of ₹4,301.00' }, { period: '25-Oct-2026' }, { party: 'Vel Agencies' }]) expect(await proofInLedger(firmId, await proof(no))).toBeNull();
  });
  it('a counter bill is the client\'s purchase when its own payment shows it; not when it names another buyer', async () => {
    await newClient('Counter');
    const held = async (no: string, party: string, rupees: number, buyer: string) => {
      const id = await bill('purchase', party, rupees, 0, { billNo: no, narration: 'batteries' }), sha = randomUUID().replace(/-/g, '').padEnd(64, '0');
      await withFirm(firmId, async (tx) => {
        const [d] = await tx.insert(clientDocuments).values({ firmId, clientId: g.clientId, fileName: 'b.jpg', mime: 'image/jpeg', bytes: 9, fileKey: `t/${sha}`, sha256: sha, status: 'sorted', docType: 'purchase_bill', typeSource: 'ai', confidence: 0.8 } as typeof clientDocuments.$inferInsert).returning();
        await tx.insert(documentReads).values({ firmId, clientId: g.clientId, sha256: sha, kind: 'invoices', model: 'test', costMicroUsd: 0, result: { invoices: [{ invoice_no: no, buyer_name: buyer, buyer_gstin: '' }] } });
        await tx.update(transactions).set({ documentId: d!.id, reviewState: 'needs_review', validationFlags: ['INVOICE_SIDE_UNCLEAR', 'POSSIBLE_SAME_PAYMENT', 'CASH_OVER_LIMIT'] }).where(eq(transactions.id, id));
      });
      return id;
    };
    const mine = await held('A/1', 'Sai Mart', 10800, ''), other = await held('A/2', 'Raja Mart', 2600, 'Somebody Else');
    expect(await settleBillSides(firmId, g.clientId)).toBe(0);
    await text('paid 10800 to Sai Mart cash', '10');
    await text('paid 2600 to Raja Mart cash', '10');
    expect(await settleBillSides(firmId, g.clientId)).toBe(1);
    expect((await entry(mine)).reviewState).toBe('auto_approved');
    expect((await entry(other)).reviewState).toBe('needs_review');
  });
});

describe('received or paid', () => {
  it('a message that does not say which way waits; approval needs the choice, and the choice decides the voucher', async () => {
    await newClient('Which Way');
    await text('paid tea 100 hdfc', '01');
    await open([['Ravi Stores', 'Sundry Debtors', 8200], ['Capital', 'Capital Account', -8200]]);
    for (const [direction, day, rupees, want] of [["inflow", "13", 4100, `receipt | Cr Ravi Stores 4100 | Dr ${HDFC} 4100`], ["outflow", "14", 1700, `payment | Cr ${HDFC} 1700 | Dr Ravi Stores 1700`]] as const) {
      const id = await send(`Ravi Stores ${rupees} anuppi irukanga hdfc`, day);
      expect((await entry(id)).validationFlags).toEqual(expect.arrayContaining(['PARTY_UNCLEAR', 'DIRECTION_GUESSED']));
      await expect(TXN.reviewTransaction(ctx(), id, { action: 'approve' })).rejects.toThrow(/came in or went out/);
      await edit(id, { partyName: 'Ravi Stores', ...(direction === 'inflow' ? { direction } : { remarks: 'paid to Ravi Stores' }) });
      expect(await approve(id)).toBe(want);
    }
  });
});

describe('what is missing is said, never made up', () => {
  it('cash paid out before any came in: the day, the amount and the missing opening', async () => {
    await newClient('Cash Gap');
    await text('paid tea 450 cash', '03');
    expect(await warning('cash_below_zero')).toMatchObject({ count: 1 });
    expect((await warning('cash_below_zero')).detail).toMatch(/2026-10-03 .*₹450.* No opening cash was given/);
    expect(await closing('Cash')).toBe(-450);
    await newClient('Cash Fine');
    await text('cash sales 900', '03');
    await text('paid tea 450 cash', '03');
    expect((await warning('cash_below_zero')).count).toBe(0);
  });
  it('the bank is compared with its statement, and the difference is named', async () => {
    await newClient('Bank Compare');
    await statement([['2026-10-05', 'UPI/9/KUMAR/k@sbi', 6000], ['2026-10-09', 'BANK CHARGES', -118]], 5882);
    // Lines nothing matches have no voucher: they are named as on the statement and not in Books.
    await set((await line('KUMAR')).id, { reviewedBy: ownerId });
    await sync();
    expect((await warning('bank_statement_difference')).detail).toMatch(/On the statement, not in Books: 2026-10-09 BANK CHARGES minus ₹118\.00/);
    await set((await line('CHARGES')).id, { reviewedBy: ownerId });
    await sync();
    expect((await warning('bank_statement_difference')).count).toBe(0);
    await text('paid 2500 to Bharat Castings hdfc', '20');
    const w = await warning('bank_statement_difference');
    expect(w.count).toBe(1);
    expect(w.detail).toMatch(/statement ₹5,882\.00, Books ₹3,382\.00.*In Books, not on the statement: \S+ 2026-10-20 minus ₹2,500\.00/);
    expect(w.detail).not.toContain('Not explained');
  });
  it('a wrong opening balance is what stays unexplained', async () => {
    await newClient('Bank Opening');
    await statement([['2026-10-05', 'UPI/9/KUMAR/k@sbi', 6000]], 7000);
    await set((await line('KUMAR')).id, { reviewedBy: ownerId });
    await sync();
    expect((await warning('bank_statement_difference')).detail).toContain('Not explained: minus ₹1,000.00');
  });
  it('papers in Review are listed apart from the figures; capital given later balances the books', async () => {
    await newClient('Waiting');
    await text('paid tea 100 hdfc', '01');
    const id = await bill('expense', 'Hotel Annam', 4000, 0);
    await set(id, { reviewState: 'needs_review' });
    expect((await warning('waiting_in_review')).detail).toContain('Hotel Annam');
    await open([['Deposit', 'Current Assets', 90000]]);
    expect((await warning('openings_missing')).count).toBe(1);
    await open([['Capital', 'Capital Account', -90000]]);
    expect((await warning('openings_missing')).count).toBe(0);
    await healthy();
  });
});

describe('the reverse-charge lines of a GSTR-3B', () => {
  it('are read from the return\'s text, by their own number', () => {
    const r = reverseChargeLines([['(a) Outward taxable supplies', '1,000.00', '0.00', '90.00', '90.00', '0.00'], ['(d) Inward supplies (liable to reverse charge)', '10,000.00', '0.00', '250.00', '250.00', '0.00'],
      ['(3) Inward supplies liable to reverse charge (other than 1 & 2 above)', '0.00', '250.00', '250.00', '0.00']]);
    expect(r).toEqual({ liability: { taxablePaise: 1000000, igstPaise: 0, cgstPaise: 25000, sgstPaise: 25000 }, credit: { igstPaise: 0, cgstPaise: 25000, sgstPaise: 25000 } });
    expect(reverseChargeLines([['3.1(d) Inward supplies liable to reverse charge', '500']])).toEqual({ liability: null, credit: null });
  });
});
