/**
 * Six-phases Phase 6 — end-to-end acceptance (real Postgres + RLS, Redis, S3; mock AI readers).
 *
 * One client's month through both inputs (WhatsApp and Client Documents), into its own Books, checked on the
 * actual rows: the voucher lines (party, ledger, Dr/Cr, date, amount, tax), bill-wise outstanding, no duplicate
 * voucher, the processing status, and the trace back to the source document. Each step builds on the one before.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MockExtractor, writeMockPng } from '@ledgerlens/core';
import { billRaw, goodRaw } from '@ledgerlens/core/testutil';
import { writeMockPdf } from '@ledgerlens/core/mockpdf';
import { MockInvoiceExtractor } from '@ledgerlens/core/invoice-extractor';
import type { InvoiceRaw } from '@ledgerlens/core/invoice-rows';
import {
  bankAccounts, bankLines, bankStatements, captures, clientDocuments, clients, closeAppDb, deBankStatementLines, deCapturePostings, deCompanies,
  deLedgers, deVoucherEntries, deVouchers, eq, and, inArray, sql, transactions, withFirm,
} from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { keys, putObject } from '@ledgerlens/server';
import { ingestMedia } from './processors/ingest';
import { processExtract } from './processors/extract';
import { enterDocument } from './processors/document-entries';
import { statementIntake } from './processors/statement-intake';
import { booksSync } from './processors/books-sync';
import { fileTds } from './processors/doc-matching';

const CLIENT = 'Vetri Textiles';
const GSTIN = '33AAACV1234F1Z5';
const KUMAR = { name: 'Kumar Yarns', gstin: '33AAKFK5678G1Z2' };
const RAVI = { name: 'Ravi Traders', gstin: '33AAAFR1111A1Z1' };
const MSG_TS = new Date('2026-11-20T06:30:00Z');

const DE = '@ledgerlens/modules/data-entry/server';
type Mod = Record<string, (...a: never[]) => Promise<unknown>>;
let firmId = '';
let g: Awaited<ReturnType<typeof makeGroup>>;
const payReader = new MockExtractor({ modelName: 'claude-haiku-5-5' });
const deps = { primary: payReader, fallback: payReader };
const invoiceReader = new MockInvoiceExtractor();

beforeAll(async () => {
  ({ firmId } = await makeFirm());
  g = await makeGroup(firmId, { clientName: CLIENT });
  await withFirm(firmId, (tx) => tx.update(clients).set({ gstin: GSTIN }).where(eq(clients.id, g.clientId)));
});
afterAll(() => closeAppDb());

/* ---------- inputs ---------- */

const inv = (o: Partial<InvoiceRaw>): InvoiceRaw => ({
  seller_name: CLIENT, seller_gstin: GSTIN, buyer_name: KUMAR.name, buyer_gstin: KUMAR.gstin, invoice_no: 'VT/101',
  invoice_date: '04/11/2026', hsn: '5205', description: 'Cotton yarn', taxable_value: '10,000.00', cgst: '900.00', sgst: '900.00', igst: '',
  cess: '', round_off: '', total: '11,800.00', is_credit_or_debit_note: false, ...o,
});
const fromRavi = { seller_name: RAVI.name, seller_gstin: RAVI.gstin, buyer_name: CLIENT, buyer_gstin: GSTIN };

/** A file uploaded in Client Documents and sorted as `docType`, then entered into the Ledger. */
async function upload(docType: string, invoices: InvoiceRaw[]) {
  const id = randomUUID();
  const fileName = `${docType}-${id.slice(0, 4)}.pdf`;
  const body = await writeMockPdf({ invoices });
  const fileKey = keys.document(firmId, g.clientId, id, fileName);
  await putObject(fileKey, body, 'application/pdf');
  await withFirm(firmId, (tx) => tx.insert(clientDocuments).values({ id, firmId, clientId: g.clientId, fileName, mime: 'application/pdf', bytes: body.length, fileKey, status: 'sorted', docType, typeSource: 'ai' }));
  const out = await enterDocument(firmId, id, { extractor: invoiceReader });
  return { id, out, body };
}

let seed = 900;
/** A WhatsApp image with its caption, as the webhook stores it, then ingest-media → extract. */
async function whatsapp(file: Buffer, caption: string | null) {
  const [c] = await withFirm(firmId, (tx) => tx.insert(captures).values({
    firmId, clientId: g.clientId, clientGroupId: g.groupId, waMessageId: `AC${randomUUID().slice(0, 12)}`, senderName: 'Owner', messageTs: MSG_TS,
    rawMessage: { key: { id: 'x' } }, status: 'received', caption, kind: 'image', mime: 'image/png',
  }).returning());
  await ingestMedia(firmId, c!.id, { download: async () => ({ base64: file.toString('base64'), mimetype: 'image/png' }) });
  const out = await processExtract(firmId, c!.id, deps);
  const [t] = await withFirm(firmId, (tx) => tx.select().from(transactions).where(eq(transactions.captureId, c!.id)));
  return { captureId: c!.id, out, t };
}

/** A file already stored as a sorted client document (register, certificate, salary sheet…). */
async function rawDoc(docType: string, fileName: string, body: Buffer, mime: string) {
  const id = randomUUID();
  const fileKey = keys.document(firmId, g.clientId, id, fileName);
  await putObject(fileKey, body, mime);
  await withFirm(firmId, (tx) => tx.insert(clientDocuments).values({ id, firmId, clientId: g.clientId, fileName, mime, bytes: body.length, fileKey, status: 'sorted', docType, typeSource: 'ai' }));
  return id;
}
const docRow = async (id: string) => (await withFirm(firmId, (tx) => tx.select().from(clientDocuments).where(eq(clientDocuments.id, id))))[0]!;
/** A message in the group as the webhook stores it (text or file). */
async function rawCapture(v: Partial<typeof captures.$inferInsert>) {
  const [c] = await withFirm(firmId, (tx) => tx.insert(captures).values({
    firmId, clientId: g.clientId, clientGroupId: g.groupId, waMessageId: `AC${randomUUID().slice(0, 12)}`, senderName: 'Owner', messageTs: MSG_TS,
    rawMessage: { key: { id: 'x' } }, status: 'received', kind: 'image', mime: 'image/png', ...v,
  } as typeof captures.$inferInsert).returning());
  return c!;
}
/** A photo from a given sender at a given time, through ingest-media → extract. */
async function whatsappFrom(file: Buffer, caption: string | null, messageTs: Date, senderJid: string) {
  const c = await rawCapture({ caption, messageTs, senderJid });
  await ingestMedia(firmId, c.id, { download: async () => ({ base64: file.toString('base64'), mimetype: 'image/png' }) });
  const out = await processExtract(firmId, c.id, deps);
  const [t] = await withFirm(firmId, (tx) => tx.select().from(transactions).where(eq(transactions.captureId, c.id)));
  return { captureId: c.id, out, t };
}

/* ---------- Books, as rows ---------- */

const sync = async () => {
  const r = (await booksSync(firmId, g.clientId)) as { failed?: number };
  return r;
};
async function companyId(): Promise<string> {
  const [co] = await withFirm(firmId, (tx) => tx.select().from(deCompanies).where(and(eq(deCompanies.clientId, g.clientId), eq(deCompanies.space, 'auditos'))));
  return co!.id;
}
/** The active voucher an entry posted to: its type, date and lines ("Dr Sales 10000.00"). */
async function voucherOf(transactionId: string) {
  return withFirm(firmId, async (tx) => {
    const [p] = await tx.select().from(deCapturePostings).where(eq(deCapturePostings.transactionId, transactionId));
    if (!p?.voucherId || p.status !== 'posted') return null;
    const [v] = await tx.select().from(deVouchers).where(eq(deVouchers.id, p.voucherId));
    if (v?.status !== 'active') return null;
    const lines = await tx
      .select({ name: deLedgers.name, type: deVoucherEntries.entryType, amount: deVoucherEntries.amountPaise })
      .from(deVoucherEntries).innerJoin(deLedgers, eq(deLedgers.id, deVoucherEntries.ledgerId))
      .where(eq(deVoucherEntries.voucherId, p.voucherId)).orderBy(deVoucherEntries.position);
    return { id: v.id, type: v.voucherTypeCode, date: v.date, lines: lines.map((l) => `${l.type === 'dr' ? 'Dr' : 'Cr'} ${l.name} ${(Number(l.amount) / 100).toFixed(2)}`) };
  });
}
async function activeVoucherCount(): Promise<number> {
  const co = await companyId();
  return (await withFirm(firmId, (tx) => tx.select({ id: deVouchers.id }).from(deVouchers).where(and(eq(deVouchers.tallyCompanyId, co), eq(deVouchers.status, 'active'))))).length;
}
const entriesOf = (documentId: string) => withFirm(firmId, (tx) => tx.select().from(transactions).where(eq(transactions.documentId, documentId)));
const books = async () => {
  const ab = (await import(`${DE}/autoBooks`)) as Mod & { inBooks<T>(f: string, fn: () => Promise<T>): Promise<T>; session(f: string): unknown };
  const { BookkeepingReportService: R } = (await import(`${DE}/services/BookkeepingReportService`)) as { BookkeepingReportService: Record<string, (...a: unknown[]) => Promise<never>> };
  const { trialBalance } = (await import(`${DE}/engine/balances`)) as { trialBalance(c: string, f?: object): Promise<{ rows: { ledgerName?: string; name?: string; closingPaise?: number }[]; totals: { balanced: boolean; differencePaise: number } }> };
  const co = await companyId();
  return {
    co,
    outstanding: (side: 'receivable' | 'payable') => ab.inBooks(firmId, () => R.outstandings!(ab.session(firmId), co, { side, asOf: '2026-11-30' })) as Promise<{ parties: { ledger_name: string; total_paise: number; bills: { bill_ref: string; pending_paise: number }[] }[] }>,
    tb: () => ab.inBooks(firmId, () => trialBalance(co, {})),
  };
};

/* ---------- the month ---------- */

const ids: Record<string, string> = {};

describe('Phase 6 — one client, both channels, into Books', () => {
  it('opening balances with bill-wise debtors are set from the trial balance and the debtors list', async () => {
    const { fileOpeningBalances } = (await import(`${DE}/autoOpenings`)) as { fileOpeningBalances(f: string, c: string, n: string, s: { rows: string[][] }[], k: string, asOf?: string | null, opening?: boolean, doc?: string | null): Promise<{ state: string }> };
    const TB = [['Trial Balance as on 31-03-2026'], ['Particulars', 'Debit', 'Credit'], ['Capital Account', '', ''], ['Owner Capital', '', '1,15,000'],
      ['Sundry Debtors', '', ''], [KUMAR.name, '15,000', ''], ['ICICI Bank', '1,00,000', ''], ['Grand Total', '1,15,000', '1,15,000']];
    expect((await fileOpeningBalances(firmId, g.clientId, CLIENT, [{ rows: TB }], 'trial_balance')).state).toBe('set');
    const LIST = [['Sundry Debtors opening as on 31-03-2026'], ['Party Name', 'Bill No', 'Amount'], [KUMAR.name, 'VT/90', '10,000'], [KUMAR.name, 'VT/97', '5,000']];
    expect((await fileOpeningBalances(firmId, g.clientId, CLIENT, [{ rows: LIST }], 'debtors', null, true, null)).state).toBe('set');
    const b = await books();
    const kumar = (await b.outstanding('receivable')).parties.find((p) => p.ledger_name === KUMAR.name)!;
    expect(kumar.total_paise).toBe(1_500_000);
    expect(kumar.bills.map((x) => [x.bill_ref, x.pending_paise]).sort()).toEqual([['VT/90', 1_000_000], ['VT/97', 500_000]]);
  });

  it('a sales invoice (Client Documents) posts a Sales voucher: Dr customer, Cr Sales and output GST — traced to its file', async () => {
    const d = await upload('sales_invoice', [inv({})]);
    expect(d.out).toMatchObject({ state: 'entered', entries: 1 });
    const [t] = await entriesOf(d.id);
    ids.saleDoc = d.id; ids.sale = t!.id;
    expect(t).toMatchObject({ billKind: 'sale', partyName: KUMAR.name, billNo: 'VT/101', amountPaise: 1_180_000, reviewState: 'auto_approved', documentId: d.id });
    await sync();
    const v = await voucherOf(t!.id);
    console.log('sale →', v);
    expect(v?.type).toMatch(/sales/i);
    expect(v?.date).toBe('2026-11-04');
    expect(v?.lines).toContain(`Dr ${KUMAR.name} 11800.00`);
    expect(v?.lines.some((l) => /^Cr .*Sales.* 10000\.00$/.test(l))).toBe(true);
    expect(v?.lines.some((l) => /^Cr .*CGST.* 900\.00$/.test(l))).toBe(true);
    expect(v?.lines.some((l) => /^Cr .*SGST.* 900\.00$/.test(l))).toBe(true);
  });

  it('a purchase bill posts a Purchase voucher with input GST; a supplier credit note reduces the supplier', async () => {
    const p = await upload('purchase_bill', [inv({ ...fromRavi, invoice_no: 'RT/77', invoice_date: '06/11/2026' })]);
    const [pt] = await entriesOf(p.id);
    ids.purchase = pt!.id;
    const cn = await upload('credit_note', [inv({ ...fromRavi, invoice_no: 'CN/3', invoice_date: '10/11/2026', taxable_value: '1,000.00', cgst: '90.00', sgst: '90.00', total: '1,180.00', is_credit_or_debit_note: true })]);
    const [ct] = await entriesOf(cn.id);
    ids.note = ct!.id;
    expect(pt).toMatchObject({ billKind: 'purchase', partyName: RAVI.name, amountPaise: 1_180_000 });
    expect(ct).toMatchObject({ billKind: 'purchase_return', partyName: RAVI.name, amountPaise: 118_000 });
    await sync();
    const pv = await voucherOf(pt!.id), cv = await voucherOf(ct!.id);
    console.log('purchase →', pv, '\nnote →', cv);
    expect(pv?.lines).toContain(`Cr ${RAVI.name} 11800.00`);
    expect(pv?.lines.some((l) => /^Dr .*Purchase.* 10000\.00$/.test(l))).toBe(true);
    expect(pv?.lines.some((l) => /^Dr .*CGST.* 900\.00$/.test(l))).toBe(true);
    expect(cv?.lines).toContain(`Dr ${RAVI.name} 1180.00`);
    expect(cv?.lines.some((l) => /^Cr .*CGST.* 90\.00$/.test(l))).toBe(true);
    const ravi = (await (await books()).outstanding('payable')).parties.find((x) => x.ledger_name === RAVI.name)!;
    expect(Math.abs(ravi.total_paise)).toBe(1_062_000); // 11,800 − 1,180
  });

  it('the customer pays on WhatsApp naming the invoice: a Receipt settles VT/101 only; the opening bills stay open', async () => {
    const r = await whatsapp(writeMockPng(goodRaw({
      amount: '₹11,800.00', utr: '332000000101', txn_datetime: '18 Nov 2026, 11:20 am', remarks: 'VT/101', screenshot_perspective: 'receiver',
      payer: { name: KUMAR.name, vpa: 'kumaryarns@okicici', account_masked: null, bank: 'ICICI Bank' },
      payee: { name: CLIENT, vpa: 'vetritex@okhdfc', account_masked: null, bank: 'HDFC Bank' },
    }), { seed: seed++ }), 'Kumar Yarns paid for invoice VT/101');
    ids.receipt = r.t!.id;
    expect(r.t).toMatchObject({ direction: 'inflow', amountPaise: 1_180_000, reviewState: 'auto_approved', utr: '332000000101' });
    await sync();
    const v = await voucherOf(r.t!.id);
    console.log('receipt →', v);
    expect(v?.type).toMatch(/receipt/i);
    expect(v?.date).toBe('2026-11-18');
    expect(v?.lines).toContain(`Cr ${KUMAR.name} 11800.00`);
    expect(v?.lines.some((l) => /^Dr .*(Bank|HDFC).* 11800\.00$/.test(l))).toBe(true);
    const kumar = (await (await books()).outstanding('receivable')).parties.find((p) => p.ledger_name === KUMAR.name)!;
    expect(kumar.bills.map((x) => [x.bill_ref, x.pending_paise]).sort()).toEqual([['VT/90', 1_000_000], ['VT/97', 500_000]]);
    expect(kumar.total_paise).toBe(1_500_000);
  });

  it('duplicates across channels: the same invoice uploaded again, and the same receipt resent on WhatsApp, add no voucher', async () => {
    const before = await activeVoucherCount();
    const again = await upload('sales_invoice', [inv({})]);
    expect(again.out).toMatchObject({ entries: 0, duplicates: 1 });
    const resent = await whatsapp(writeMockPng(goodRaw({
      amount: '₹11,800.00', utr: '332000000101', txn_datetime: '18 Nov 2026, 11:20 am', remarks: 'VT/101', screenshot_perspective: 'receiver',
      payer: { name: KUMAR.name, vpa: 'kumaryarns@okicici', account_masked: null, bank: 'ICICI Bank' },
      payee: { name: CLIENT, vpa: 'vetritex@okhdfc', account_masked: null, bank: 'HDFC Bank' },
    }), { seed: seed++ }), null);
    expect(resent.t?.reviewState ?? 'duplicate').toMatch(/duplicate|needs_review/);
    await sync();
    expect(await activeVoucherCount()).toBe(before);
  });

  it('an expense bill with no date anywhere is held, never posted with a guessed date', async () => {
    const r = await whatsapp(writeMockPng(billRaw({ merchant_name: 'Sri Murugan Stores', bill_no: 'SM-4', bill_date: null, total_amount: '850.00', totals_seen: ['850.00'] }), { seed: seed++ }), null);
    console.log('no-date bill →', r.t?.reviewState, r.t?.validationFlags);
    expect(r.t?.reviewState).not.toMatch(/approved/);
    await sync();
    expect(await voucherOf(r.t!.id)).toBeNull();
  });

  it('the bank statement is read, its receipt line matches the WhatsApp payment and reaches Books reconciliation', async () => {
    await withFirm(firmId, (tx) => tx.insert(bankAccounts).values({ firmId, clientId: g.clientId, kind: 'bank', bankName: 'ICICI Bank', last4: null }));
    const csv = [
      'S No.,Value Date,Transaction Date,Cheque Number,Transaction Remarks,Withdrawal Amount (INR ),Deposit Amount (INR ),Balance (INR )',
      '1,18/11/2026,18/11/2026,-,UPI/332000000101/VT101/kumaryarns@okicici/ICICI Bank,0.00,11800.00,111800.00',
      '2,25/11/2026,25/11/2026,-,BANK CHARGES NOV,236.00,0.00,111564.00',
    ].join('\n');
    const statementId = randomUUID(), docId = randomUUID(), fileName = 'icici-nov.csv';
    const fileKey = keys.statement(firmId, statementId, fileName);
    await putObject(fileKey, Buffer.from(csv), 'text/csv');
    await withFirm(firmId, async (tx) => {
      await tx.insert(bankStatements).values({ id: statementId, firmId, clientId: g.clientId, bankName: 'Unknown', fileKey, fileName, source: 'upload', parseStatus: 'queued', uploadedBy: 'test' });
      await tx.insert(clientDocuments).values({ id: docId, firmId, clientId: g.clientId, fileName, mime: 'text/csv', bytes: csv.length, fileKey, status: 'sorted', docType: 'bank_statement', typeSource: 'ai', statementId });
    });
    expect(await statementIntake(firmId, statementId)).toMatchObject({ status: 'parsed', inserted: 2 });
    const { reconcile } = await import('./processors/reconcile');
    await reconcile(firmId, { clientId: g.clientId });
    const [rt] = await withFirm(firmId, (tx) => tx.select().from(transactions).where(eq(transactions.id, ids.receipt!)));
    expect(rt).toMatchObject({ reconState: 'matched' });
    await sync();
    const co = await companyId();
    const lines = await withFirm(firmId, (tx) => tx.select().from(deBankStatementLines).where(eq(deBankStatementLines.tallyCompanyId, co)));
    console.log('statement lines →', lines.map((l) => [l.date, l.description, Number(l.debitPaise), Number(l.creditPaise), l.status]));
    expect(lines).toHaveLength(2);
    const receiptLine = lines.find((l) => Number(l.creditPaise) === 1_180_000)!;
    expect(receiptLine.status).toBe('matched');
    // The bank charge has no proof: it is its own statement entry, with no voucher until a person approves it.
    const charge = await withFirm(firmId, (tx) => tx.select().from(transactions).where(and(eq(transactions.clientId, g.clientId), eq(transactions.source, 'statement'), eq(transactions.amountPaise, 23_600))));
    expect(charge).toHaveLength(1);
    expect(lines.find((l) => Number(l.debitPaise) === 23_600)!.status).toBe('unmatched');
    expect(await withFirm(firmId, (tx) => tx.select().from(deCapturePostings).where(eq(deCapturePostings.transactionId, charge[0]!.id)))).toEqual([]);
    const { statementLinesSql } = (await import('@ledgerlens/modules/clients/server/statement-progress')) as { statementLinesSql(id: unknown): never };
    const [open] = await withFirm(firmId, (tx) => tx.execute(sql`select ${statementLinesSql(sql`${statementId}::uuid`)} as lines`)) as unknown as { lines: object }[];
    expect(open!.lines).toMatchObject({ total: 2, unexplained: 1, posted: 1 });
    await withFirm(firmId, (tx) => tx.update(transactions).set({ reviewState: 'approved', reviewedBy: 'test' }).where(eq(transactions.id, charge[0]!.id)));
    await sync();
    const cv = await voucherOf(charge[0]!.id);
    console.log('bank charge →', cv);
    expect(cv?.lines).toContain('Dr Bank Charges 236.00');
    expect(cv?.lines).toContain('Cr ICICI Bank 236.00');
    // The bank match tells which account the customer paid into: the receipt now debits ICICI, not "Bank (not known yet)".
    const rv = await voucherOf(ids.receipt!);
    console.log('receipt after the match →', rv);
    expect(rv?.lines).toEqual(['Dr ICICI Bank 11800.00', `Cr ${KUMAR.name} 11800.00`]);
    // The statement's opening agrees with the trial balance: ICICI 1,00,000 + 11,800 − 236.
    const icici = (await (await books()).tb()).rows.find((r) => r.ledgerName === 'ICICI Bank') as { closingPaise: number } | undefined;
    expect(icici?.closingPaise).toBe(11_156_400);
  });

  it('a screenshot whose in/out view contradicts its names (paid out, to the client itself) waits in Review', async () => {
    const r = await whatsapp(writeMockPng(goodRaw({
      amount: '₹2,000.00', utr: '332000000199', txn_datetime: '19 Nov 2026, 9:00 am', remarks: null, screenshot_perspective: 'sender',
      payer: { name: 'Sri Ganesh Mills', vpa: 'ganesh@okaxis', account_masked: null, bank: 'Axis Bank' },
      payee: { name: CLIENT, vpa: 'vetritex@okhdfc', account_masked: null, bank: 'HDFC Bank' },
    }), { seed: seed++ }), null);
    expect(r.t?.validationFlags).toContain('DIRECTION_GUESSED');
    expect(r.t?.reviewState).toBe('needs_review');
    await sync();
    expect(await voucherOf(r.t!.id)).toBeNull();
  });

  it('payroll: a salary register posts the month (Cr Salary Payable); the salary paid on WhatsApp clears it, never the expense twice', async () => {
    const body = await writeMockPdf({ salary: {
      title: 'Salary for November 2026', handwritten: false, unreadable: [],
      header: ['Emp Code', 'Employee Name', 'Basic', 'HRA', 'Gross', 'Net Pay'],
      rows: [{ cells: ['E1', 'Arun Kumar', '20000', '8000', '28000', '28000'] }, { cells: ['E2', 'Divya S', '15000', '6000', '21000', '21000'] }],
    } });
    const id = await rawDoc('salary', 'salary-nov.pdf', body, 'application/pdf');
    expect((await enterDocument(firmId, id)).state).toBe('entered');
    expect((await docRow(id)).result?.note).toMatch(/Payroll for 2026-11 posted in Books/);
    const pay = await whatsapp(writeMockPng(goodRaw({
      amount: '₹28,000.00', utr: '332000000301', txn_datetime: '19 Nov 2026, 6:00 pm', remarks: null, screenshot_perspective: 'sender',
      payer: { name: CLIENT, vpa: 'vetritex@okhdfc', account_masked: null, bank: 'HDFC Bank' },
      payee: { name: 'Arun Kumar', vpa: 'arun@okaxis', account_masked: null, bank: 'Axis Bank' },
    }), { seed: seed++ }), 'November salary paid to Arun Kumar');
    console.log('salary flags →', pay.t?.validationFlags);
    expect(pay.t?.reviewState).toBe('auto_approved');
    await sync();
    const v = await voucherOf(pay.t!.id);
    console.log('salary paid →', v);
    expect(v?.lines[0]).toMatch(/^Dr Salary Payable 28000\.00$/);
    const sp = (await (await books()).tb()).rows.find((r) => r.ledgerName === 'Salary Payable') as { closingPaise: number } | undefined;
    expect(sp?.closingPaise).toBe(-2_100_000); // 49,000 owed − 28,000 paid: Divya's 21,000 still payable
  });

  it('TDS: a certificate of tax the client deducted on RT/77 posts one journal (Dr supplier, Cr TDS Payable), once', async () => {
    const id = await rawDoc('tds_certificate', 'form16a.pdf', Buffer.from('%PDF-1.4 tds'), 'application/pdf');
    const doc = await docRow(id);
    const facts = { read: async (k: string) => ({ kind: k, model: 'test', costMicroUsd: 0, facts: { rows: [{ deductor: CLIENT, deductee: RAVI.name, section: '194Q', amount: '10,000.00', tds: '100.00', reference: 'RT/77', date: '15/11/2026' }] } as never }) };
    await fileTds(firmId, doc, { facts } as never);
    await fileTds(firmId, doc, { facts } as never); // a retry
    const co = await companyId();
    const tds = await withFirm(firmId, async (tx) => {
      const vs = await tx.select().from(deVouchers).where(and(eq(deVouchers.tallyCompanyId, co), eq(deVouchers.status, 'active')));
      const t = vs.filter((v) => v.narration?.startsWith('TDS'));
      const lines = t.length ? await tx.select({ name: deLedgers.name, type: deVoucherEntries.entryType, amount: deVoucherEntries.amountPaise }).from(deVoucherEntries)
        .innerJoin(deLedgers, eq(deLedgers.id, deVoucherEntries.ledgerId)).where(eq(deVoucherEntries.voucherId, t[0]!.id)) : [];
      return { count: t.length, lines: lines.map((l) => `${l.type === 'dr' ? 'Dr' : 'Cr'} ${l.name} ${(Number(l.amount) / 100).toFixed(2)}`).sort() };
    });
    console.log('TDS →', tds);
    expect(tds.count).toBe(1);
    expect(tds.lines).toEqual([`Cr TDS Payable 100.00`, `Dr ${RAVI.name} 100.00`]);
  });

  it('fixed asset: a fixed-asset bill posts to its own asset ledger under Fixed Assets with input GST', async () => {
    const d = await upload('fixed_asset_bill', [inv({ ...fromRavi, invoice_no: 'RT/80', invoice_date: '12/11/2026', description: 'Dell Latitude Laptop', taxable_value: '50,000.00', cgst: '4,500.00', sgst: '4,500.00', total: '59,000.00' })]);
    const [t] = await entriesOf(d.id);
    expect(t).toMatchObject({ billKind: 'purchase', amountPaise: 5_900_000, documentId: d.id });
    await sync();
    const v = await voucherOf(t!.id);
    console.log('asset →', v);
    expect(v?.lines).toContain(`Cr ${RAVI.name} 59000.00`);
    const assetLine = v?.lines.find((l) => /^Dr .* 50000\.00$/.test(l));
    expect(assetLine).toMatch(/Laptop/);
    const name = assetLine!.replace(/^Dr (.*) 50000\.00$/, '$1');
    const group = await withFirm(firmId, async (tx) => (await tx.execute(sql`select g.name from de_ledgers l join de_groups g on g.id = l.group_id where l.company_id = ${await companyId()} and l.name = ${name}`)) as unknown as { name: string }[]);
    expect(group[0]?.name).toMatch(/Fixed Assets/);
    expect(v?.lines.some((l) => /^Dr .*CGST.* 4500\.00$/.test(l))).toBe(true);
  });

  it('sales register (CSV): the invoice already in Books is only checked; the missing one is entered and posted once', async () => {
    const before = await activeVoucherCount();
    const body = Buffer.from(['Sales Register Nov 2026', 'Date,Invoice No,Customer,GSTIN,Taxable Value,CGST,SGST,IGST,Invoice Total',
      `04/11/2026,VT/101,${KUMAR.name},${KUMAR.gstin},"10,000.00",900,900,,"11,800.00"`,
      '09/11/2026,VT/102,Kaveri Traders,29AABCK2222B1Z6,5000,,,900,5900'].join('\n'));
    const id = await rawDoc('sales_register', 'sales-register-nov.csv', body, 'text/csv');
    expect(await enterDocument(firmId, id, { extractor: invoiceReader })).toMatchObject({ state: 'entered' });
    expect(await entriesOf(id)).toMatchObject([{ billNo: 'VT/102', billKind: 'sale', amountPaise: 590_000 }]);
    expect((await docRow(id)).result).toMatchObject({ entries: 1, recon: { rows: 2, matched: 1, missing: [] } });
    await sync();
    expect(await activeVoucherCount()).toBe(before + 1);
  });

  it('purchase list (Excel / CSV), posted; then a bill PDF and a bill photo of its rows → the same vouchers, never a second one', async () => {
    const before = await activeVoucherCount();
    const body = Buffer.from(['Date,Supplier,GSTIN,Bill No,Taxable Value,CGST,SGST,IGST,Total', '22-10-2026,Kongu Network Solutions,33AAMFK2210J1Z0,KNS/221,40000,3600,3600,0,47200',
      '18-10-2026,Sai Stationery Mart,Unregistered,SSM-0457,10800,0,0,0,10800'].join('\n'));
    // Sorted as "purchase bill": the guard goes by how the entries were read, not by the file's type.
    const id = await rawDoc('purchase_bill', 'purchases oct.csv', body, 'text/csv');
    await enterDocument(firmId, id, { extractor: invoiceReader });
    await sync();
    expect(await activeVoucherCount()).toBe(before + 2);
    const rows = await entriesOf(id);
    const pdf = await upload('expense_bill', [inv({ buyer_name: CLIENT, buyer_gstin: GSTIN, seller_name: 'Kongu Network Solutions', seller_gstin: '33AAMFK2210J1Z0', invoice_no: 'KNS/221', invoice_date: '22/10/2026', description: 'Internet repair', taxable_value: '40,000.00', cgst: '3,600.00', sgst: '3,600.00', total: '47,200.00' })]);
    expect(pdf.out).toMatchObject({ entries: 0, merged: 1 });
    const photo = await whatsapp(writeMockPng(billRaw({ merchant_name: 'Sai Stationery Mart', bill_no: 'SSM-0457', bill_date: '18/10/2026', total_amount: '10,800.00', totals_seen: ['10,800.00'] }), { seed: seed++ }), null);
    expect(photo.out).toMatchObject({ status: 'merged', transactionId: rows.find((r) => r.billNo === 'SSM-0457')!.id });
    await sync();
    expect(await activeVoucherCount()).toBe(before + 2);
    // The bill says it is an expense: its voucher moves from Purchases to the expense head.
    const lines = (await voucherOf(rows.find((r) => r.billNo === 'KNS/221')!.id))!.lines;
    expect(lines).toContain('Cr Kongu Network Solutions 47200.00');
    expect(lines.join()).not.toMatch(/Purchases/);
  });

  it('WhatsApp: an introducing text, then two photos → both read with it; another sender and a captioned photo keep their own', async () => {
    const t0 = new Date('2026-11-22T04:00:00Z');
    const at = (min: number) => new Date(t0.getTime() + min * 60_000);
    await rawCapture({ kind: 'text', textBody: 'Anna Nagar site cement bills', messageTs: at(0), senderJid: 'owner@s.whatsapp.net', status: 'not_entry' });
    const a = await whatsappFrom(writeMockPng(billRaw({ merchant_name: 'Sri Balaji Cements', bill_no: 'SB-11', bill_date: '21/11/2026', total_amount: '4,200.00', totals_seen: ['4,200.00'] }), { seed: seed++ }), null, at(1), 'owner@s.whatsapp.net');
    const b = await whatsappFrom(writeMockPng(billRaw({ merchant_name: 'Sri Balaji Cements', bill_no: 'SB-12', bill_date: '21/11/2026', total_amount: '3,150.00', totals_seen: ['3,150.00'] }), { seed: seed++ }), null, at(2), 'owner@s.whatsapp.net');
    const other = await whatsappFrom(writeMockPng(billRaw({ merchant_name: 'Kovai Stationers', bill_no: 'KS-3', bill_date: '21/11/2026', total_amount: '640.00', totals_seen: ['640.00'] }), { seed: seed++ }), null, at(3), 'accountant@s.whatsapp.net');
    for (const x of [a, b]) {
      const cap = (await withFirm(firmId, (tx) => tx.select().from(captures).where(eq(captures.id, x.captureId))))[0]!;
      expect(cap.caption).toBe('Anna Nagar site cement bills');
      expect(cap.captionIntent).toMatchObject({ project: 'Anna Nagar' });
      expect((x.t!.extractionRaw as { caption?: { project?: string } }).caption?.project).toBe('Anna Nagar');
    }
    expect((await withFirm(firmId, (tx) => tx.select().from(captures).where(eq(captures.id, other.captureId))))[0]!.caption).toBeNull();
    await sync();
    const va = await voucherOf(a.t!.id);
    console.log('intro-captioned bill →', va);
    expect(va).not.toBeNull();
  });

  it('WhatsApp: two introducing texts in a row, then a photo → held for the client to say which (nothing posted)', async () => {
    const t0 = new Date('2026-11-23T04:00:00Z');
    const at = (min: number) => new Date(t0.getTime() + min * 60_000);
    await rawCapture({ kind: 'text', textBody: 'office rent bills', messageTs: at(0), senderJid: 'owner2@s.whatsapp.net', status: 'not_entry' });
    await rawCapture({ kind: 'text', textBody: 'Skyline project diesel', messageTs: at(1), senderJid: 'owner2@s.whatsapp.net', status: 'not_entry' });
    const x = await whatsappFrom(writeMockPng(billRaw({ merchant_name: 'Indian Oil Outlet', bill_no: 'IO-77', bill_date: '22/11/2026', total_amount: '2,000.00', totals_seen: ['2,000.00'] }), { seed: seed++ }), null, at(2), 'owner2@s.whatsapp.net');
    expect(x.t?.validationFlags).toContain('CAPTION_AMBIGUOUS');
    expect(x.t?.reviewState).toBe('needs_review');
    await sync();
    expect(await voucherOf(x.t!.id)).toBeNull();
  });

  it('Client Documents description: read first, it sets the purpose and project of the upload; the same bill sent on WhatsApp later adds nothing', async () => {
    const id = randomUUID();
    const body = await writeMockPdf({ invoices: [inv({ seller_name: 'Murugan Hardware', seller_gstin: '33AAAFM9999M1Z9', buyer_name: CLIENT, buyer_gstin: GSTIN, invoice_no: 'MH-501', invoice_date: '24/11/2026', description: 'Sundries', taxable_value: '2,000.00', cgst: '180.00', sgst: '180.00', total: '2,360.00' })] });
    const fileKey = keys.document(firmId, g.clientId, id, 'mh-501.pdf');
    await putObject(fileKey, body, 'application/pdf');
    await withFirm(firmId, (tx) => tx.insert(clientDocuments).values({ id, firmId, clientId: g.clientId, fileName: 'mh-501.pdf', mime: 'application/pdf', bytes: body.length, fileKey, status: 'sorted', docType: 'expense_bill', typeSource: 'ai', description: 'Skyline project repair work' }));
    await enterDocument(firmId, id, { extractor: invoiceReader });
    const [t] = await entriesOf(id);
    expect((t!.extractionRaw as { caption?: { project?: string; text?: string } }).caption).toMatchObject({ project: 'Skyline', text: 'Skyline project repair work' });
    await sync();
    const v = await voucherOf(t!.id);
    console.log('described bill →', v);
    expect(v?.lines.some((l) => /^Dr Repairs & Maintenance /.test(l))).toBe(true);
    const before = await activeVoucherCount();
    // the very same bill (same bill no, party, amount) photographed and sent on WhatsApp
    const wa = await whatsapp(writeMockPng(billRaw({ merchant_name: 'Murugan Hardware', bill_no: 'MH-501', bill_date: '24/11/2026', total_amount: '2,360.00', totals_seen: ['2,360.00'] }), { seed: seed++ }), null);
    console.log('same bill on WhatsApp →', wa.t?.reviewState, wa.t?.validationFlags, wa.out);
    await sync();
    expect(await activeVoucherCount()).toBe(before);
  });

  it('bank statement status: Partially reconciled while a line sits on an unknown ledger; never "Posted" just for being read', async () => {
    const { documentStage, statementOutstanding } = (await import('@ledgerlens/modules/clients/shared/document-stage')) as typeof import('../../app-modules/clients/shared/document-stage');
    const { statementLinesSql } = (await import('@ledgerlens/modules/clients/server/statement-progress')) as { statementLinesSql(id: unknown): never };
    const [st] = await withFirm(firmId, (tx) => tx.select().from(bankStatements).where(eq(bankStatements.clientId, g.clientId)));
    const progress = async () => {
      const [r] = await withFirm(firmId, (tx) => tx.execute(sql`select ${statementLinesSql(sql`${st!.id}::uuid`)} as lines`)) as unknown as { lines: { total: number; unexplained: number; held: number; unknown: number; posted: number } }[];
      const [s2] = await withFirm(firmId, (tx) => tx.select().from(bankStatements).where(eq(bankStatements.id, st!.id)));
      return { lines: r!.lines, stage: documentStage({ status: 'sorted', statement: { parseStatus: s2!.parseStatus, status: s2!.status, lines: r!.lines } }) };
    };
    const p = await progress();
    console.log('statement →', p.stage, statementOutstanding(p.lines), JSON.stringify(await withFirm(firmId, (tx) => tx.select({ n: bankLines.narration, m: bankLines.matchState, t: bankLines.transactionId }).from(bankLines).where(eq(bankLines.statementId, st!.id)))));
    // Both lines are explained (receipt matched, bank charge its own entry posted to Bank Charges) and in Books.
    expect(p.lines).toMatchObject({ total: 2, unexplained: 0, held: 0, unknown: 0, posted: 2, ignored: 0 });
    expect(p.stage).toBe('posted');
    // A new statement line nobody explains: the statement is only partly reconciled, and says what is open.
    await withFirm(firmId, (tx) => tx.insert(bankLines).values({ firmId, statementId: st!.id, bankAccountId: st!.bankAccountId!, postedAt: new Date('2026-11-27T06:00:00Z'), narration: 'NEFT/XYZ/UNKNOWN', debitPaise: 777_00, lineHash: `acc-${randomUUID()}` }));
    const q = await progress();
    expect(q.stage).not.toBe('posted');
    expect(['partially_reconciled', 'matching']).toContain(q.stage);
    expect(statementOutstanding(q.lines)).toMatch(/1 not matched/);
    const { reconcile } = await import('./processors/reconcile');
    await reconcile(firmId, { clientId: g.clientId });
    await sync();
    const r = await progress();
    console.log('after the unknown line →', r.stage, statementOutstanding(r.lines));
    expect(r.stage).toBe('partially_reconciled'); // nothing matched it: no voucher, the party is still to be said
    expect(r.lines).toMatchObject({ unexplained: 1, unknown: 0, posted: 2 });
  });

  it('final Books: the trial balance agrees, and every Ledger entry but the unmatched bank line has exactly one active voucher', async () => {
    const b = await books();
    const tb = await b.tb();
    expect(tb.totals.balanced).toBe(true);
    expect(tb.totals.differencePaise).toBe(0);
    const live = await withFirm(firmId, (tx) => tx.select({ id: transactions.id }).from(transactions)
      .where(and(eq(transactions.clientId, g.clientId), inArray(transactions.reviewState, ['auto_approved', 'approved']))));
    const posts = await withFirm(firmId, (tx) => tx.select().from(deCapturePostings).where(eq(deCapturePostings.tallyCompanyId, b.co)));
    const byTxn = new Map(posts.map((p) => [p.transactionId, p]));
    const missing = live.filter((t) => byTxn.get(t.id)?.status !== 'posted');
    expect(await withFirm(firmId, (tx) => tx.select({ n: transactions.narration, s: transactions.source }).from(transactions).where(inArray(transactions.id, missing.map((t) => t.id))))).toEqual([{ n: expect.stringContaining('NEFT/XYZ/UNKNOWN'), s: 'statement' }]);
    const voucherIds = posts.filter((p) => p.status === 'posted').map((p) => p.voucherId);
    expect(new Set(voucherIds).size).toBe(voucherIds.length);
    // Payables after the note; receivables back to the opening bills.
    expect((await b.outstanding('receivable')).parties.find((p) => p.ledger_name === KUMAR.name)?.total_paise).toBe(1_500_000);
  });
});
