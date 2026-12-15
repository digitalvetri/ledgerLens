/**
 * Stage 1 accounting fixes, end to end (real Postgres + RLS; no AI): a typed message or a read bill → Ledger → Books
 * voucher → GSTR-3B, TDS report, Profit & Loss, Balance Sheet. Expected figures are worked out by hand in the comments.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { and, bankAccounts, captures, clients, closeAppDb, deCapturePostings, deCompanies, deLedgers, deVoucherEntries, deVouchers, entryProofs, eq, isNull, transactions, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { parseTextCapture } from './processors/parse-text';
import { booksSync } from './processors/books-sync';

/* eslint-disable @typescript-eslint/no-explicit-any -- report shapes come from the app module, loaded at run time */
const DE = '@ledgerlens/modules/data-entry/server';
let AB: any, R: any, GST: any, GSVC: any, POST: any, TDS: any, AGST: any;
let firmId = '';
let g: Awaited<ReturnType<typeof makeGroup>>;
const HDFC = 'HDFC Bank XX4321';

async function newClient(name: string) {
  g = await makeGroup(firmId, { clientName: name });
  await withFirm(firmId, (tx) => tx.insert(bankAccounts).values({ firmId, clientId: g.clientId, kind: 'bank', bankName: 'HDFC Bank', accountMasked: 'XX4321', last4: '4321' }));
}
beforeAll(async () => {
  ({ firmId } = await makeFirm());
  AB = await import(`${DE}/autoBooks`);
  R = (await import(`${DE}/services/BookkeepingReportService`)).BookkeepingReportService;
  GST = await import(`${DE}/engine/gst`);
  GSVC = (await import(`${DE}/services/BookkeepingGstService`)).BookkeepingGstService;
  POST = await import(`${DE}/engine/posting`);
  TDS = await import(`${DE}/autoTds`);
  AGST = await import(`${DE}/autoGst`);
});
afterAll(() => closeAppDb());

const inBooks = <T>(fn: (session: unknown) => Promise<T>): Promise<T> => AB.inBooks(firmId, () => fn(AB.session(firmId)));
const company = async () => (await withFirm(firmId, (tx) => tx.select().from(deCompanies).where(and(eq(deCompanies.clientId, g.clientId), isNull(deCompanies.deletedAt)))))[0]!.id;
const sync = () => booksSync(firmId, g.clientId);
const posting = async (id: string) => (await withFirm(firmId, (tx) => tx.select().from(deCapturePostings).where(eq(deCapturePostings.transactionId, id))))[0];
const entry = async (id: string) => (await withFirm(firmId, (tx) => tx.select().from(transactions).where(eq(transactions.id, id))))[0]!;

async function voucher(id: string): Promise<string | null> {
  const p = await posting(id);
  if (!p?.voucherId || p.status !== 'posted') return null;
  return withFirm(firmId, async (tx) => {
    const [v] = await tx.select().from(deVouchers).where(eq(deVouchers.id, p.voucherId!));
    const ls = await tx.select({ n: deLedgers.name, t: deVoucherEntries.entryType, a: deVoucherEntries.amountPaise }).from(deVoucherEntries).innerJoin(deLedgers, eq(deLedgers.id, deVoucherEntries.ledgerId)).where(eq(deVoucherEntries.voucherId, v!.id));
    const sum = (t: string) => ls.filter((l) => l.t === t).reduce((n, l) => n + Number(l.a), 0);
    expect(sum('dr')).toBe(sum('cr'));
    return [v!.voucherTypeCode, ...ls.map((l) => `${l.t === 'dr' ? 'Dr' : 'Cr'} ${l.n} ${Number(l.a) / 100}`).sort()].join(' | ');
  });
}
async function text(body: string) {
  const [c] = await withFirm(firmId, (tx) => tx.insert(captures).values({
    firmId, clientId: g.clientId, clientGroupId: g.groupId, waMessageId: `S1${randomUUID().slice(0, 12)}`, messageTs: new Date('2026-10-12T06:30:00Z'), kind: 'text', textBody: body, status: 'queued',
  }).returning());
  await parseTextCapture(firmId, c!.id);
  await sync();
  const [p] = await withFirm(firmId, (tx) => tx.select().from(entryProofs).where(eq(entryProofs.captureId, c!.id)));
  const id = p!.transactionId;
  return { id, v: (await voucher(id)) ?? `held: ${(await entry(id)).validationFlags.join(',') || (await posting(id))?.error}` };
}
let n = 0;
/** A bill as the document reader leaves it in the Ledger (rupees). */
async function bill(kind: 'sale' | 'purchase' | 'expense', party: string, taxable: number, tax: number, over: { narration?: string; asset?: string; rcm?: boolean; igst?: boolean; total?: number; billNo?: string; reviewed?: boolean } = {}) {
  const P = (r: number) => Math.round(r * 100);
  const [c] = await withFirm(firmId, (tx) => tx.insert(captures).values({
    firmId, clientId: g.clientId, clientGroupId: g.groupId, waMessageId: `S1${randomUUID().slice(0, 12)}`, messageTs: new Date('2026-10-12T06:30:00Z'), kind: 'image', status: 'extracted',
  } as typeof captures.$inferInsert).returning());
  const [t] = await withFirm(firmId, (tx) => tx.insert(transactions).values({
    firmId, clientId: g.clientId, clientGroupId: g.groupId, captureId: c!.id, shortId: randomUUID().slice(0, 8).toUpperCase(), amountPaise: P(over.total ?? taxable + tax), txnAt: new Date('2026-10-10T06:30:00Z'),
    direction: kind === 'sale' ? 'inflow' : 'outflow', provider: 'other', txnStatus: 'success', source: 'bill', reviewState: 'auto_approved', payMode: 'unknown', partyName: party,
    billNo: over.billNo ?? `B-${++n}`, billKind: kind, narration: over.narration ?? null,
    billTax: { ...(kind === 'expense' ? { itc: true } : {}), partyGstin: '33AAHFC1187L1Z3', taxablePaise: P(taxable), cgstPaise: over.igst ? null : P(tax / 2), sgstPaise: over.igst ? null : P(tax / 2), igstPaise: over.igst ? P(tax) : null, ...(over.rcm ? { reverseCharge: true } : {}), ...(over.asset ? { asset: true, assetName: over.asset } : {}) },
    valueSources: { amount: 'printed', date: 'printed', tax: 'printed', party: 'printed' },
  } as typeof transactions.$inferInsert).returning());
  return t!.id;
}
const r3b = async () => { const co = await company(); return inBooks(() => GST.gstr3b(co, '2026-10-01', '2026-10-31')) as Promise<any>; };
const ledgerClosing = async (name: string) => { const co = await company(); const tb = await inBooks((s) => R.trialBalance(s, co, {})) as any; return (tb.rows.find((r: any) => r.ledgerName === name)?.closingPaise ?? 0) / 100; };
async function healthy() {
  const co = await company();
  const tb = await inBooks((s) => R.trialBalance(s, co, {})) as any;
  const bs = await inBooks((s) => R.balanceSheet(s, co, { asOf: '2027-03-31' })) as any;
  expect(tb.totals.differencePaise).toBe(0);
  expect(bs.differencePaise).toBe(0);
}
const pl = async () => { const co = await company(); return inBooks((s) => R.profitAndLoss(s, co, {})) as Promise<any>; };

describe('GSTR-3B: expense bills, credit on hold, reverse charge', () => {
  it('October by hand, before and after the reverse-charge tax is paid', async () => {
    await newClient('Kaveri Engineering Works');
    await bill('sale', 'Arun Stores', 200000, 36000, { narration: 'machined parts' });
    await bill('purchase', 'Steel House', 50000, 9000, { narration: 'steel rods' });
    await bill('expense', 'Print Hub', 10000, 1800, { narration: 'visiting cards and letter heads' });
    const car = await bill('purchase', 'City Autos', 500000, 140000, { asset: 'Maruti Swift Car' });
    const lunch = await bill('expense', 'Annapoorna', 2000, 100, { narration: 'restaurant lunch for staff' });
    const rcm = await bill('purchase', 'KPN Freight', 20000, 1000, { rcm: true, total: 20000, narration: 'freight inward' });
    await bill('purchase', 'Late Filer', 10000, 1800, { billNo: 'H-1', narration: 'bolts' });
    await sync();
    expect(await voucher(car)).toBe('purchase | Cr City Autos 640000 | Dr Maruti Swift Car 640000');
    expect(await voucher(lunch)).not.toContain('Input');
    expect(await voucher(rcm)).toBe('purchase | Cr GST Payable on Reverse Charge 1000 | Cr KPN Freight 20000 | Dr Input CGST 500 | Dr Input SGST 500 | Dr Purchases 20000');
    await AGST.postItcHold(firmId, g.clientId, [{ billNo: 'H-1', party: 'Late Filer', date: '2026-10-10', igstPaise: 0, cgstPaise: 90000, sgstPaise: 90000 }]);

    // each of CGST / SGST: purchases 4,500 + reverse charge 500 + H-1 900, expense 900 = 6,800 booked;
    // less on hold 900, less reverse charge not yet paid 500 = 5,400 usable. Output 18,000 → 12,600 each.
    let d = await r3b();
    expect(d.itcAvailable).toMatchObject({ cgstPaise: 540000, sgstPaise: 540000, igstPaise: 0, totalPaise: 1080000 });
    expect(d.itcNotAvailable).toMatchObject({ onHold: { totalPaise: 180000 }, reverseChargeUnpaid: { totalPaise: 100000 } });
    expect(d.reverseCharge).toMatchObject({ taxableValuePaise: 2000000, cgstPaise: 50000, sgstPaise: 50000, totalPaise: 100000, paidPaise: 0 });
    expect(d.netPayable.totalPaise).toBe(2520000);
    expect(d.totalCashPayablePaise).toBe(2620000);

    const co = await company();
    const ids = new Map((await withFirm(firmId, (tx) => tx.select().from(deLedgers).where(eq(deLedgers.tallyCompanyId, co)))).map((l) => [l.name, l.id]));
    const capital = await text('capital introduced 100000 hdfc');
    expect(capital.v).toContain(`Dr ${HDFC} 100000`);
    const bank = (await withFirm(firmId, (tx) => tx.select().from(deLedgers).where(and(eq(deLedgers.tallyCompanyId, co), eq(deLedgers.name, HDFC)))))[0]!.id;
    await inBooks(() => POST.postVoucher(co, { voucherTypeCode: 'payment', date: '2026-11-15', narration: 'RCM challan', entries: [{ ledgerId: ids.get('GST Payable on Reverse Charge'), entryType: 'dr', amountPaise: 100000 }, { ledgerId: bank, entryType: 'cr', amountPaise: 100000 }] }, 'test'));
    d = await r3b();
    expect(d.itcAvailable.totalPaise).toBe(1180000);
    expect(d.reverseCharge.paidPaise).toBe(100000);
    expect(d.netPayable.totalPaise).toBe(2420000);
    // the return agrees with the ledgers themselves
    expect(await ledgerClosing('Input CGST')).toBe(5900);
    expect(await ledgerClosing('Input SGST')).toBe(5900);
    // a set-off journal is not a supply: the return does not move
    await AGST.postGstSetOff(firmId, g.clientId, '2026-10-31');
    expect(await r3b()).toEqual(d);
    await healthy();
    // nothing is posted twice
    const before = (await sync()) as any;
    expect(before?.posted ?? 0).toBe(0);
  });

  it('reverse charge on a blocked supply: the tax is still owed, no credit', async () => {
    await newClient('Nila Consultants');
    const cab = await bill('purchase', 'Metro Cabs', 10000, 500, { rcm: true, total: 10000, narration: 'cab hire for the month' });
    await sync();
    expect(await voucher(cab)).toBe('purchase | Cr GST Payable on Reverse Charge 500 | Cr Metro Cabs 10000 | Dr Purchases 10500');
    const d = await r3b();
    expect(d.itcAvailable.totalPaise).toBe(0);
    expect(d.reverseCharge.totalPaise).toBe(50000);
    expect(d.totalCashPayablePaise).toBe(50000);
  });
});

describe('TDS report', () => {
  it('finds the ledgers the automatic posting makes: deducted, receivable, paid, balance', async () => {
    await newClient('Tara Services');
    await bill('purchase', 'Vel Contractors', 100000, 18000, { billNo: 'V1', narration: 'fabrication' });
    await bill('sale', 'Big Customer', 200000, 36000, { billNo: 'S1', narration: 'services' });
    await sync();
    const row = { section: '194C', date: '2026-10-11' };
    const out = await TDS.postTdsRows(firmId, g.clientId, 'doc-1', [
      { ...row, party: 'Vel Contractors', weDeducted: true, tdsPaise: 200000, billNo: 'V1' },
      { ...row, party: 'Big Customer', weDeducted: false, tdsPaise: 400000, billNo: 'S1' },
    ]);
    expect(out.posted).toBe(2);
    expect((await text('tds paid 1500 hdfc')).v).toBe(`payment | Cr ${HDFC} 1500 | Dr TDS Payable 1500`);
    const co = await company();
    const rep = await inBooks((s) => GSVC.statutorySummary(s, co, 'tds', { from: '2026-10-01', to: '2026-10-31' })) as any;
    // deducted 2,000, paid 1,500 → 500 still payable; customers deducted 4,000 → receivable
    expect(rep.totals).toEqual({ deducted_paise: 200000, paid_paise: 150000, payable_paise: 50000, receivable_paise: 400000 });
    expect(rep.rows.map((r: any) => [r.ledger_name, r.direction])).toEqual(expect.arrayContaining([['TDS Payable', 'payable'], ['TDS Receivable', 'receivable']]));
    expect(await ledgerClosing('TDS Payable')).toBe(-500);
    expect(await ledgerClosing('TDS Receivable')).toBe(4000);
    await healthy();
  });
});

describe('accrued income and bad debts recovered, from a typed message', () => {
  it('accrued income is income and a receivable; an accrued expense stays an expense', async () => {
    await newClient('Accrual Traders');
    expect((await text('accrued interest income 5000')).v).toBe('journal | Cr Interest Income 5000 | Dr Accrued Interest Receivable 5000');
    expect((await text('commission income accrued 3000')).v).toBe('journal | Cr Commission Income 3000 | Dr Accrued Commission Receivable 3000');
    expect((await text('outstanding rent income 8000')).v).toBe('journal | Cr Rent Income 8000 | Dr Accrued Rent Receivable 8000');
    expect((await text('interest accrued on fixed deposit 4000')).v).toBe('journal | Cr Interest Income 4000 | Dr Accrued Interest Receivable 4000');
    expect((await text('rent payable 7000')).v).toBe('journal | Cr Rent Payable 7000 | Dr Rent 7000');
    expect((await text('provision for audit fees 5100')).v).toBe('journal | Cr Audit Fees Payable 5100 | Dr Audit Fees 5100');
    const p = await pl();
    expect(p.income.totalPaise).toBe(2000000); // 5,000 + 3,000 + 8,000 + 4,000
    expect(p.expenses.totalPaise).toBe(1210000);
    expect(p.netProfitPaise).toBe(790000);
    expect(await ledgerClosing('Accrued Interest Receivable')).toBe(9000);
    await healthy();
  });

  it('a recovery, part then rest, is income; the customer and the old write-off stay as they were', async () => {
    await newClient('Recovery Traders');
    await text('Sold goods 10000 to Kumar Stores on credit');
    expect((await text('bad debts written off 10000 Kumar Stores')).v).toBe('journal | Cr Kumar Stores 10000 | Dr Bad Debts 10000');
    expect(await ledgerClosing('Kumar Stores')).toBe(0);
    const part = await text('bad debts recovered from Kumar Stores 4000 cash');
    expect(part.v).toBe('receipt | Cr Bad Debts Recovered 4000 | Dr Cash 4000');
    const rest = await text('received 6000 from Kumar Stores bad debt recovered hdfc');
    expect(rest.v).toBe(`receipt | Cr Bad Debts Recovered 6000 | Dr ${HDFC} 6000`);
    expect(await ledgerClosing('Kumar Stores')).toBe(0);
    expect(await ledgerClosing('Bad Debts')).toBe(10000);
    expect(await ledgerClosing('Bad Debts Recovered')).toBe(-10000);
    const vid = (await posting(part.id))!.voucherId!;
    const [v] = await withFirm(firmId, (tx) => tx.select().from(deVouchers).where(eq(deVouchers.id, vid)));
    expect(v!.narration).toMatch(/recovery of bad debt written off on 2026-10-12 \(JNL-\d+, ₹10000\.00\)/);
    expect((await pl()).netProfitPaise).toBe(1000000); // sale 10,000 − written off 10,000 + recovered 10,000
    await sync();
    expect((await posting(part.id))!.voucherId).toBe(vid); // not posted again
    await healthy();
  });
});

describe('input GST on cars and food', () => {
  it('blocked, claimable and unclear bills', async () => {
    await newClient('Plain Manufacturing');
    const lorry = await bill('purchase', 'City Autos', 1000000, 280000, { asset: 'Tata lorry' });
    const bus = await bill('purchase', 'City Autos', 1000000, 280000, { asset: 'Staff bus 26 seater' });
    const tea = await bill('purchase', 'Nilgiri Agencies', 1000, 50, { narration: 'tea powder' });
    const motor = await bill('purchase', 'Pump World', 10000, 1800, { narration: 'electric motor 5 HP' });
    await sync();
    expect(await voucher(lorry)).toContain('Dr Input CGST 140000');
    expect(await voucher(bus)).toContain('Dr Input CGST 140000');
    expect(await voucher(motor)).toContain('Dr Input CGST 900');
    expect(await voucher(tea)).toBeNull();
    expect(await entry(tea)).toMatchObject({ reviewState: 'needs_review', validationFlags: ['ITC_UNCLEAR'] });
    // a person approves: the credit is taken
    await withFirm(firmId, (tx) => tx.update(transactions).set({ reviewState: 'approved', reviewedBy: 'user-1', reviewedAt: new Date() }).where(eq(transactions.id, tea)));
    await sync();
    expect(await voucher(tea)).toBe('purchase | Cr Nilgiri Agencies 1050 | Dr Input CGST 25 | Dr Input SGST 25 | Dr Purchases 1000');
    await healthy();
  });

  it('the same bills of a business that deals in them are claimable', async () => {
    await newClient('Sri Balaji Cars');
    const stock = await bill('purchase', 'Maruti Depot', 500000, 140000, { narration: 'Swift car' });
    await sync();
    expect(await voucher(stock)).toContain('Dr Input CGST 70000');
    await newClient('Annai Foods');
    const tea = await bill('purchase', 'Nilgiri Agencies', 1000, 50, { narration: 'tea powder' });
    await sync();
    expect(await voucher(tea)).toContain('Dr Input CGST 25');
  });

  it('a voucher already in Books with the credit taken is left exactly as it is', async () => {
    // posted while the rules allow the credit; then the client's name no longer says it deals in cars / food, so the
    // rules would now block one and question the other: neither voucher may move.
    await newClient('Older Cars and Foods');
    const car = await bill('purchase', 'Maruti Depot', 500000, 140000, { narration: 'Swift car' });
    const tea = await bill('purchase', 'Nilgiri Agencies', 1000, 50, { narration: 'tea powder' });
    await sync();
    const was = [await posting(car), await posting(tea)];
    expect(was.every((p) => p?.status === 'posted')).toBe(true);
    await withFirm(firmId, (tx) => tx.update(clients).set({ name: `Plain ${randomUUID().slice(0, 6)}` }).where(eq(clients.id, g.clientId)));
    await sync();
    expect([await posting(car), await posting(tea)]).toEqual(was);
    expect((await entry(tea)).reviewState).toBe('auto_approved');
  });
});
