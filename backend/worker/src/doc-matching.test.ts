/**
 * Documents that match / reconcile instead of creating entries: tax challans and loan papers are matched to bank lines
 * (pending until the statement arrives, never a second entry), GST returns are compared with the Ledger.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FactsExtractor, FactsKind } from '@ledgerlens/core/doc-facts';
import { and, bankStatements, clientDocuments, closeAppDb, eq, transactions, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { keys, putObject } from '@ledgerlens/server';
import { fileChallan, fileGst, fileLoan, fileOrder, monthOf, pickLine, registerPlan } from './processors/doc-matching';

let firmId: string;
let clientId: string;
beforeAll(async () => {
  ({ firmId } = await makeFirm());
  ({ clientId } = await makeGroup(firmId, { clientName: 'Lens Enterprises' }));
});
afterAll(async () => { await closeAppDb(); });

const facts = (kind: FactsKind, f: unknown): FactsExtractor => ({ read: async (k) => ({ kind: k, facts: (k === kind ? f : {}) as never, model: 'test', costMicroUsd: 0 }) });
async function pdfDoc(docType: string) {
  const id = randomUUID();
  const fileName = `${docType}-${id.slice(0, 4)}.pdf`;
  const key = keys.document(firmId, clientId, id, fileName);
  await putObject(key, Buffer.from('%PDF-1.4 test'), 'application/pdf');
  await withFirm(firmId, (tx) => tx.insert(clientDocuments).values({ id, firmId, clientId, fileName, mime: 'application/pdf', bytes: 10, fileKey: key, status: 'sorted', docType, typeSource: 'ai' }));
  const [d] = await withFirm(firmId, (tx) => tx.select().from(clientDocuments).where(eq(clientDocuments.id, id)));
  return d!;
}
const bankLine = (direction: 'inflow' | 'outflow', amountPaise: number, iso: string) => withFirm(firmId, async (tx) => (await tx.insert(transactions).values({
  firmId, clientId, shortId: randomUUID().slice(0, 8), source: 'statement', reviewState: 'auto_approved', txnStatus: 'success', direction, amountPaise, txnAt: new Date(`${iso}T11:00:00+05:30`), narration: 'NEFT',
}).returning({ id: transactions.id }))[0]!.id);
const statement = (from: string, to: string) => withFirm(firmId, (tx) => tx.insert(bankStatements).values({
  firmId, clientId, bankName: 'Test Bank', fileKey: `t/${randomUUID()}`, fileName: 's.pdf', source: 'upload', parseStatus: 'parsed', periodStart: new Date(`${from}T00:00:00+05:30`), periodEnd: new Date(`${to}T23:00:00+05:30`),
}));
const txn = async (id: string) => (await withFirm(firmId, (tx) => tx.select().from(transactions).where(eq(transactions.id, id))))[0]!;
const count = async () => (await withFirm(firmId, (tx) => tx.select({ id: transactions.id }).from(transactions).where(and(eq(transactions.firmId, firmId), eq(transactions.clientId, clientId))))).length;
const resultOf = async (id: string) => (await withFirm(firmId, (tx) => tx.select().from(clientDocuments).where(eq(clientDocuments.id, id))))[0]!.result;

describe('documents matched with the bank', () => {
  it('a GST challan waits for the statement, then posts its bank line to GST Payable — never a second entry', async () => {
    const doc = await pdfDoc('tax_challan');
    const fx = facts('challan', { challans: [{ tax: 'gst', date: '20/10/2026', amount: '18,450.00', reference: 'CPIN 1', period: 'Sep 2026' }] });
    const before = await count();
    expect((await fileChallan(firmId, doc, { facts: fx })).note).toMatch(/1 waiting for the bank statement/);
    expect(await resultOf(doc.id)).toMatchObject({ pending: true });

    await statement('2026-10-01', '2026-10-31');
    const line = await bankLine('outflow', 1_845_000, '2026-10-21');
    expect((await fileChallan(firmId, doc, { facts: fx })).note).toMatch(/1 matched to the bank statement/);
    expect(await txn(line)).toMatchObject({ category: 'tax_gst' });
    expect(await resultOf(doc.id)).toMatchObject({ filed: 'matched', matched: 1 });
    expect(await count()).toBe(before + 1); // only the bank line itself
  });

  it('a challan not on a statement that covers its date is held, with the reason', async () => {
    const doc = await pdfDoc('tax_challan');
    const r = await fileChallan(firmId, doc, { facts: facts('challan', { challans: [{ tax: 'tds', date: '07/10/2026', amount: '3,000', reference: '', period: '' }] }) });
    expect(r.note).toMatch(/not on the bank statement/);
    expect(await resultOf(doc.id)).toMatchObject({ held: true });
  });

  it('loan: disbursal split into loan, fee and GST; a due EMI split into principal and interest; a future EMI is not expected', async () => {
    await statement('2026-09-01', '2026-09-30');
    const credit = await bankLine('inflow', 98_820_000, '2026-09-05');
    const emi1 = await bankLine('outflow', 3_331_400, '2026-10-05');
    const doc = await pdfDoc('loan');
    const fx = facts('loan', {
      lender: 'Test Finance Ltd', principal: '10,00,000', processing_fee: '10,000', fee_gst: '1,800', net_disbursed: '9,88,200', disbursal_date: '05/09/2026',
      schedule: [
        { no: '1', date: '05/10/2026', emi: '33,314', interest: '10,000', principal: '23,314', closing: '9,76,686' },
        { no: '2', date: '05/01/2027', emi: '33,314', interest: '9,767', principal: '23,547', closing: '9,53,139' },
      ],
    });
    const r = await fileLoan(firmId, doc, { facts: fx, today: '2026-12-06' });
    expect(r.note).toMatch(/2 matched/);
    expect(await txn(credit)).toMatchObject({ category: 'loan_in', billTax: { loan: { kind: 'disbursal', principalPaise: 100_000_000, feePaise: 1_000_000, feeGstPaise: 180_000 } } });
    expect(await txn(emi1)).toMatchObject({ category: 'loan_emi', billTax: { loan: { kind: 'emi', principalPaise: 2_331_400, interestPaise: 1_000_000 } } });
  });

  it('GSTR-3B totals are compared with the month in the Ledger; no entry is made', async () => {
    await withFirm(firmId, (tx) => tx.insert(transactions).values({
      firmId, clientId, shortId: randomUUID().slice(0, 8), source: 'manual', reviewState: 'auto_approved', txnStatus: 'success', direction: 'inflow',
      amountPaise: 1_180_000, txnAt: new Date('2026-11-04T12:00:00+05:30'), billKind: 'sale', billNo: 'S/1',
      billTax: { partyGstin: null, taxablePaise: 1_000_000, cgstPaise: 90_000, sgstPaise: 90_000, igstPaise: null },
    }));
    const before = await count();
    const doc = await pdfDoc('gst_return');
    await fileGst(firmId, doc, { facts: facts('gst', { form: 'GSTR-3B', period: 'Nov 2026', invoices: [], summary: { outward_taxable: '10,000', out_cgst: '900', out_sgst: '1,000' } }) });
    expect(await resultOf(doc.id)).toMatchObject({ filed: 'reconciled', recon: { rows: 3, matched: 2, mismatched: [expect.stringContaining('output SGST: return ₹1,000.00, Ledger ₹900.00')] } });
    expect(await count()).toBe(before);
  });

  it('one file with a GSTR-1 sheet and a GSTR-2B sheet: each row checked on its own side, 2B input credit spelt out', async () => {
    const before = await count();
    const doc = await pdfDoc('gst_return');
    const row = (o: Record<string, unknown>) => ({ gstin: '', party: '', invoice_no: '', date: '', taxable: '', igst: '', cgst: '', sgst: '', total: '', note: false, form: '', itc_available: '', reverse_charge: false, ...o });
    await fileGst(firmId, doc, { facts: facts('gst', { form: 'GSTR-1', period: 'Nov 2026', summary: {}, invoices: [
      row({ form: 'GSTR-1', invoice_no: 'S/1', date: '04/11/2026', taxable: '10,000', cgst: '900', sgst: '900', total: '11,800' }),
      row({ form: 'GSTR-2B', invoice_no: 'P/9', party: 'HDFC Bank', date: '30/11/2026', taxable: '500', cgst: '45', sgst: '45', total: '590', itc_available: 'yes' }),
      row({ form: 'GSTR-2B', invoice_no: 'P/10', party: 'Dot Wellness', date: '20/11/2026', taxable: '1,000', cgst: '90', sgst: '90', total: '1,180', itc_available: 'no' }),
      row({ form: 'GSTR-2B', invoice_no: 'P/11', party: 'Goods Carrier', date: '21/11/2026', taxable: '2,000', cgst: '50', sgst: '50', total: '2,100', reverse_charge: true }),
    ] }) });
    const r = (await resultOf(doc.id))!;
    // S/1 is a sale in the Ledger: matched as GSTR-1, never looked for among the purchases.
    expect(r).toMatchObject({ filed: 'reconciled', recon: { rows: 4, matched: 1 } });
    expect(r.note).toMatch(/GSTR-1 Nov 2026: 1 of 1 agree/);
    expect(r.note).toMatch(/GSTR-2B Nov 2026: 0 of 3 agree, 3 not in the Ledger/);
    expect(r.note).toMatch(/input credit available as per GSTR-2B: ₹90\.00/);
    expect(r.note).toMatch(/ITC NOT available on 1 — P\/10 Dot Wellness ₹180\.00/);
    expect(r.note).toMatch(/reverse charge on 1 — P\/11 Goods Carrier/);
    expect(await count()).toBe(before);
  });

  it('a purchase register moves a bill listed as goods out of Fixed Assets, but never one a person approved', async () => {
    const billTax = { partyGstin: null, taxablePaise: 10_000, cgstPaise: 900, sgstPaise: 900, igstPaise: null, asset: true, assetName: 'Monitor' };
    const bill = (billNo: string, by: Partial<typeof transactions.$inferInsert>) => withFirm(firmId, async (tx) => (await tx.insert(transactions).values({
      firmId, clientId, shortId: randomUUID().slice(0, 8), source: 'manual', reviewState: 'auto_approved', txnStatus: 'success', direction: 'outflow', amountPaise: 11_800, txnAt: new Date('2026-11-03T11:00:00+05:30'), partyName: 'Acme Computers', billKind: 'purchase', billNo, billTax, ...by,
    }).returning({ id: transactions.id }))[0]!.id);
    const auto = await bill('CG/1', {}), person = await bill('CG/2', { reviewState: 'approved', reviewedBy: 'user-1', reviewedAt: new Date() }), capital = await bill('CG/3', {});
    const inv = (invoice_no: string, capital_goods: boolean) => ({ seller_name: 'Acme Computers', seller_gstin: '', buyer_name: 'Lens Enterprises', buyer_gstin: '', invoice_no, invoice_date: '03/11/2026', hsn: '', description: '', taxable_value: '100', cgst: '9', sgst: '9', igst: '', cess: '', round_off: '', total: '118', is_credit_or_debit_note: false, capital_goods });
    const r = await registerPlan(firmId, await pdfDoc('purchase_register'), [inv('CG/1', false), inv('CG/2', false), inv('CG/3', true)], 'purchase', false);
    const note = r.note({ entries: 0, review: 0, merged: 0, duplicates: 0 });
    expect((await txn(auto)).billTax).not.toHaveProperty('asset');
    expect((await txn(person)).billTax).toMatchObject({ asset: true });
    expect((await txn(capital)).billTax).toMatchObject({ asset: true });
    expect(note).toMatch(/1 moved from Fixed Assets to Purchases.*CG\/1/);
    expect(note).toMatch(/left as approved: check — CG\/2/);
  });

  it('GSTR-2B gives an expense bill its input credit, except blocked kinds and bills a person approved', async () => {
    const bill = (billNo: string, partyName: string, by: Partial<typeof transactions.$inferInsert> = {}) => withFirm(firmId, async (tx) => (await tx.insert(transactions).values({
      firmId, clientId, shortId: randomUUID().slice(0, 8), source: 'manual', reviewState: 'auto_approved', txnStatus: 'success', direction: 'outflow', amountPaise: 11_800, txnAt: new Date('2026-11-04T11:00:00+05:30'), partyName, billKind: 'expense', billNo, ...by,
    }).returning({ id: transactions.id }))[0]!.id);
    const courier = await bill('IT/1', 'Swift Courier'), cab = await bill('IT/2', 'City Cabs'), person = await bill('IT/3', 'Swift Courier', { reviewState: 'approved', reviewedBy: 'user-1', reviewedAt: new Date() });
    const row = (invoice_no: string, party: string) => ({ invoice_no, date: '04/11/2026', gstin: '33AAKFD7310T1ZQ', party, taxable: '100', igst: '', cgst: '9', sgst: '9', total: '118', side: 'purchase', itc_available: 'Yes', reverse_charge: false, note: false, form: '' });
    const doc = await pdfDoc('gst_2b');
    await fileGst(firmId, doc, { facts: facts('gst', { form: 'GSTR-2B', period: 'Nov 2026', summary: {}, invoices: [row('IT/1', 'Swift Courier'), row('IT/2', 'City Cabs'), row('IT/3', 'Swift Courier')] }) });
    expect((await txn(courier)).billTax).toMatchObject({ itc: true, cgstPaise: 900, sgstPaise: 900 });
    expect((await txn(cab)).billTax).toBeNull();
    expect((await txn(person)).billTax).toBeNull();
    expect((await resultOf(doc.id))?.note).toMatch(/usually blocked — IT\/2.*/);
  });

  it('GSTR-2B is kept row by row for Books; a supplier credit note takes credit back', async () => {
    const row = (o: Record<string, unknown>) => ({ gstin: '', party: 'Row Traders', invoice_no: '', date: '06/11/2026', taxable: '1,000', igst: '', cgst: '90', sgst: '90', total: '1,180', note: false, form: '', itc_available: 'yes', reverse_charge: false, ...o });
    await withFirm(firmId, (tx) => tx.insert(transactions).values(['RW/1', 'RW/2'].map((billNo, i) => ({
      firmId, clientId, shortId: randomUUID().slice(0, 8), source: 'manual' as const, reviewState: 'auto_approved' as const, txnStatus: 'success' as const, direction: 'outflow' as const, amountPaise: i ? 100_000 : 118_000, txnAt: new Date('2026-11-06T11:00:00+05:30'), partyName: 'Row Traders', billKind: 'purchase', billNo,
      billTax: { partyGstin: null, taxablePaise: 100_000, cgstPaise: 9_000, sgstPaise: 9_000, igstPaise: null },
    }))));
    const doc = await pdfDoc('gst_2b');
    await fileGst(firmId, doc, { facts: facts('gst', { form: 'GSTR-2B', period: 'Nov 2026', summary: {}, invoices: [row({ invoice_no: 'RW/1' }), row({ invoice_no: 'RW/2' }), row({ invoice_no: 'RW/3' }), row({ invoice_no: 'RCN/1', note: true, taxable: '100', cgst: '9', sgst: '9', total: '118' })] }) });
    const r = (await resultOf(doc.id))!;
    expect(r.gst2b?.month).toBe('2026-11');
    expect(r.gst2b?.rows.map((x) => [x.no, x.state, x.ledgerPaise])).toEqual([['RW/1', 'agrees', 118_000], ['RW/2', 'differs', 100_000], ['RW/3', 'missing', null], ['RCN/1', 'missing', null]]);
    expect(r.gst2b?.rows[3]).toMatchObject({ note: true, cgstPaise: -900, totalPaise: -11_800 });
    expect(r.note).toMatch(/input credit available as per GSTR-2B: ₹522\.00/);
  });

  it('helpers: month periods, and a tie between two bank lines is never guessed', () => {
    expect(monthOf('Oct 2026')).toEqual({ from: '2026-10-01', to: '2026-10-31' });
    expect(monthOf('11/2026')).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    const d = new Date('2026-10-10T11:00:00+05:30');
    const lines = [{ id: 'a', direction: 'outflow', amountPaise: 500, txnAt: d, category: null, billTax: null }, { id: 'b', direction: 'outflow', amountPaise: 500, txnAt: d, category: null, billTax: null }];
    expect(pickLine(lines, 'outflow', 500, '2026-10-10', new Set())).toBe('tie');
    expect(pickLine(lines, 'outflow', 500, '2026-10-10', new Set(['a']))).toMatchObject({ id: 'b' });
  });
});

describe('purchase / sales orders', () => {
  it('an uploaded order is read once and kept with its lines — no entry, nothing in the Ledger', async () => {
    const doc = await pdfDoc('purchase_order');
    const before = await withFirm(firmId, (tx) => tx.select().from(transactions).where(eq(transactions.clientId, clientId)));
    const order = {
      order_no: 'PO-7', date: '01/10/2026', party: 'Vel Suppliers', party_gstin: '33AABCV1111A1Z5', place_of_supply: '',
      lines: [{ description: 'Laptop', hsn: '8471', qty: '3', unit: 'Nos', rate: '50,000', discount: '', gst_rate: '18', amount: '1,50,000' }, { description: '', hsn: '', qty: '', unit: '', rate: '', discount: '', gst_rate: '', amount: '' }],
      charges: [], advance: '', total: '1,77,000',
    };
    const out = await fileOrder(firmId, doc, { facts: facts('order', order) });
    expect(out).toMatchObject({ state: 'entered', note: expect.stringMatching(/PO-7 — Vel Suppliers: 1 line\(s\).*no accounting entry.*Purchase → Orders/) });
    const [d] = await withFirm(firmId, (tx) => tx.select().from(clientDocuments).where(eq(clientDocuments.id, doc.id)));
    expect(d!.result).toMatchObject({ filed: 'reference', order: { form: 'purchase_order', order_no: 'PO-7', lines: [expect.objectContaining({ description: 'Laptop' })] } });
    expect(await withFirm(firmId, (tx) => tx.select().from(transactions).where(eq(transactions.clientId, clientId)))).toHaveLength(before.length);
  });
});
