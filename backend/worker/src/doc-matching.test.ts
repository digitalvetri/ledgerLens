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
import { fileChallan, fileGst, fileLoan, monthOf, pickLine } from './processors/doc-matching';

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
    expect(await resultOf(doc.id)).toMatchObject({ filed: 'reconciled', recon: { rows: 3, matched: 2, mismatched: ['output SGST: return ₹1,000.00, Ledger ₹900.00'] } });
    expect(await count()).toBe(before);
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
