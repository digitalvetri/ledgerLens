/**
 * Regressions from the real-AI Digital Vetri run (2026-12-10), in the pack's own order and wording
 * (real Postgres + RLS, Redis, S3; mock AI readers). Each case is the general rule the run showed was missing.
 */
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { writeMockPdf } from '@ledgerlens/core/mockpdf';
import { MockInvoiceExtractor } from '@ledgerlens/core/invoice-extractor';
import type { InvoiceRaw } from '@ledgerlens/core/invoice-rows';
import {
  bankAccounts, bankStatements, clientDocuments, clients, closeAppDb, deCapturePostings, deCompanies, deLedgers, deVoucherEntries, deVouchers, eq, and, transactions, withFirm,
} from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { keys, putObject } from '@ledgerlens/server';
import { enterDocument } from './processors/document-entries';
import { booksSync } from './processors/books-sync';
import { fileAssetsDoc, fileGst, fileTds, recheckPending } from './processors/doc-matching';
import { statementIntake } from './processors/statement-intake';

const DE = '@ledgerlens/modules/data-entry/server';
const CLIENT = 'Digital Vetri';
const GSTIN = '33AAKFD7310T1ZQ';
let firmId = '';
let g: Awaited<ReturnType<typeof makeGroup>>;
const invoiceReader = new MockInvoiceExtractor();

beforeAll(async () => {
  ({ firmId } = await makeFirm());
  g = await makeGroup(firmId, { clientName: CLIENT });
  await withFirm(firmId, (tx) => tx.update(clients).set({ gstin: GSTIN }).where(eq(clients.id, g.clientId)));
});
afterAll(() => closeAppDb());

/* ---------- inputs ---------- */

const bill = (o: Partial<InvoiceRaw>): InvoiceRaw => ({
  seller_name: '', seller_gstin: '', buyer_name: CLIENT, buyer_gstin: GSTIN, invoice_no: '', invoice_date: '', hsn: '', description: '',
  taxable_value: '', cgst: '', sgst: '', igst: '', cess: '', round_off: '', total: '', is_credit_or_debit_note: false, ...o,
});

async function stored(docType: string, fileName: string, body: Buffer, mime: string) {
  const id = randomUUID();
  const fileKey = keys.document(firmId, g.clientId, id, fileName);
  await putObject(fileKey, body, mime);
  await withFirm(firmId, (tx) => tx.insert(clientDocuments).values({ id, firmId, clientId: g.clientId, fileName, mime, bytes: body.length, fileKey, sha256: createHash('sha256').update(body).digest('hex'), status: 'sorted', docType, typeSource: 'ai' }));
  return id;
}
/** An invoice / bill / note uploaded in Client Documents, then entered. */
async function upload(docType: string, fileName: string, invoices: InvoiceRaw[]) {
  const id = await stored(docType, fileName, await writeMockPdf({ invoices }), 'application/pdf');
  return { id, out: await enterDocument(firmId, id, { extractor: invoiceReader }) };
}
/** A spreadsheet (CSV) uploaded in Client Documents, then entered. */
async function sheet(docType: string, fileName: string, rows: string[][]) {
  const csv = rows.map((r) => r.map((c) => (/[",]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',')).join('\n');
  const id = await stored(docType, fileName, Buffer.from(csv), 'text/csv');
  return { id, out: await enterDocument(firmId, id) };
}
/** A paper read by the facts reader (mocked): TDS certificates / 26AS / 26Q, GST returns. */
const factsOf = (kind: string, facts: object) => ({ facts: { read: async (k: string) => ({ kind: k, model: 'test', costMicroUsd: 0, facts: facts as never }) } as never, kind });
async function paper(docType: string, fileName: string) {
  return stored(docType, fileName, Buffer.from(`%PDF-1.4 ${fileName} ${randomUUID()}`), 'application/pdf');
}
const docRow = async (id: string) => (await withFirm(firmId, (tx) => tx.select().from(clientDocuments).where(eq(clientDocuments.id, id))))[0]!;
const liveEntries = async (documentId: string) =>
  (await withFirm(firmId, (tx) => tx.select().from(transactions).where(eq(transactions.documentId, documentId)))).filter((t) => !['rejected', 'duplicate'].includes(t.reviewState));

/* ---------- Books, as rows ---------- */

const sync = () => booksSync(firmId, g.clientId);
async function companyId(): Promise<string> {
  const [co] = await withFirm(firmId, (tx) => tx.select().from(deCompanies).where(and(eq(deCompanies.clientId, g.clientId), eq(deCompanies.space, 'auditos'))));
  return co!.id;
}
/** Every active voucher line, as "Dr Ledger 100.00", with its voucher's narration. */
async function allLines() {
  const co = await companyId();
  return withFirm(firmId, async (tx) => {
    const rows = await tx
      .select({ v: deVouchers.id, narration: deVouchers.narration, name: deLedgers.name, type: deVoucherEntries.entryType, amount: deVoucherEntries.amountPaise })
      .from(deVoucherEntries).innerJoin(deVouchers, eq(deVouchers.id, deVoucherEntries.voucherId)).innerJoin(deLedgers, eq(deLedgers.id, deVoucherEntries.ledgerId))
      .where(and(eq(deVouchers.tallyCompanyId, co), eq(deVouchers.status, 'active')));
    return rows.map((r) => ({ voucher: r.v, narration: r.narration ?? '', ledger: r.name, line: `${r.type === 'dr' ? 'Dr' : 'Cr'} ${r.name} ${(Number(r.amount) / 100).toFixed(2)}`, paise: r.type === 'dr' ? Number(r.amount) : -Number(r.amount) }));
  });
}
const balance = async (ledger: string) => (await allLines()).filter((l) => l.ledger === ledger).reduce((n, l) => n + l.paise, 0);
async function postingsOf(transactionId: string) {
  return withFirm(firmId, (tx) => tx.select().from(deCapturePostings).where(eq(deCapturePostings.transactionId, transactionId)));
}

/* ---------- the cases ---------- */

/** The TDS / ITC journals in Books, as sorted lines per voucher (narration starts with the given text). */
async function journals(startsWith: string) {
  const ls = await allLines();
  const by = new Map<string, string[]>();
  for (const l of ls.filter((x) => x.narration.startsWith(startsWith))) by.set(l.voucher, [...(by.get(l.voucher) ?? []), l.line]);
  return [...by.values()].map((v) => v.sort());
}
const PAY_HEAD = ['Dt', 'Paid to / Recd from', 'Towards', 'Amt', 'Recd/Paid', 'Mode', 'UTR / Chq no', 'Remarks'];

describe('Digital Vetri regressions', () => {
  it('P1: a cash payment row naming a bill, then that bill → the bill is booked once (not "duplicate"), cash goes out once', async () => {
    // The payments list arrives first (the pack's order): a cash payment towards Hotel Kovai Grand's bill.
    const list = await sheet('supplier_payments', 'Payments & receipts Oct-Nov.csv', [PAY_HEAD, ['24/10/2026', 'Hotel Kovai Grand', 'HKG/24/5521', '2100', 'Paid', 'Cash', '', 'Team lunch']]);
    expect(list.out.state).toBe('entered');
    const [payment] = await liveEntries(list.id);
    expect(payment?.amountPaise).toBe(210_000);
    await sync(); // already in Books before its bill arrives
    // Then the hotel's own bill, paid in cash.
    const hotel = await upload('expense_bill', 'hotel bill.pdf', [bill({
      seller_name: 'Hotel Kovai Grand', seller_gstin: '33AAEFH2222K1Z9', invoice_no: 'HKG/24/5521', invoice_date: '24/10/2026', description: 'Team lunch',
      taxable_value: '2,000.00', cgst: '50.00', sgst: '50.00', total: '2,100.00', payment_printed: 'Cash',
    })]);
    const row = await docRow(hotel.id);
    expect(row.result?.duplicates ?? 0).toBe(0);
    // The bill is that payment's bill: merged into it (one entry), or entered as its own bill that the payment settles.
    const merged = (row.result as { matched?: number } | null)?.matched ?? 0;
    expect(merged + (row.result?.entries ?? 0)).toBe(1);
    await sync();
    const lines = await allLines();
    console.log('P1 →', lines.map((l) => l.line));
    // Cash leaves once, for 2,100; the hotel is not left owed or in advance; the bill's head carries the expense.
    expect(lines.filter((l) => l.ledger === 'Cash' && l.paise < 0).reduce((n, l) => n - l.paise, 0)).toBe(210_000);
    expect(await balance('Hotel Kovai Grand')).toBe(0);
    expect(lines.filter((l) => l.ledger === 'Hotel Kovai Grand')).toEqual([]);
    expect(lines.some((l) => /^Dr /.test(l.line) && !['Cash', 'Hotel Kovai Grand'].includes(l.ledger))).toBe(true);
    // Each live Ledger entry has exactly one posting.
    for (const t of [...(await liveEntries(list.id)), ...(await liveEntries(hotel.id))]) expect((await postingsOf(t.id)).filter((p) => p.status === 'posted').length).toBeLessThanOrEqual(1);
  });
  it('P5+: TDS the client deducted, read before the rent bill (26Q quotes the challan, not the bill) → posted when the bill arrives, once', async () => {
    const tds = { rows: [{ deductor: CLIENT, deductee: 'Sri Lakshmi Estates', section: '194-I', amount: '45000', tds: '4500', reference: 'CIN0711267703388', date: '01/10/2026' }] };
    const id = await paper('tds', '26Q_Q3_draft.pdf');
    await fileTds(firmId, await docRow(id), factsOf('tds', tds));
    expect((await docRow(id)).result?.note).toMatch(/1 not in the Ledger/);
    const rent = await upload('expense_bill', 'rent oct.pdf', [bill({ seller_name: 'Sri Lakshmi Estates', seller_gstin: '33AAKFS4410E1Z2', invoice_no: 'SLE/R/10', invoice_date: '01/10/2026', description: 'Office rent October 2026', taxable_value: '45,000.00', cgst: '4,050.00', sgst: '4,050.00', total: '53,100.00' })]);
    expect(rent.out.state).toBe('entered');
    await sync();
    // What the worker does after a Books sync: papers that did not agree are checked again (saved read, no AI).
    await recheckPending(firmId, g.clientId, (f, d) => enterDocument(f, d));
    await recheckPending(firmId, g.clientId, (f, d) => enterDocument(f, d)); // nothing new: checked once
    const j = await journals('TDS');
    console.log('P5+ TDS payable →', j, (await docRow(id)).result?.note);
    expect(j).toEqual([['Cr TDS Payable 4500.00', 'Dr Sri Lakshmi Estates 4500.00']]);
  });

  it('P5+: customer TDS — 26AS ₹1,500 against a receipt short by ₹15,000 is reported, Form 16A ₹15,000 posts; never both', async () => {
    await upload('sales_invoice', 'DV_26-27_102.pdf', [bill({ seller_name: CLIENT, seller_gstin: GSTIN, buyer_name: 'Bengaluru Brightminds Solutions LLP', buyer_gstin: '29AAKFB5555C1Z7', invoice_no: 'DV/26-27/102', invoice_date: '08/10/2026', description: 'Custom CRM module', taxable_value: '1,50,000.00', igst: '27,000.00', total: '1,77,000.00' })]);
    await sheet('customer_payments', 'receipts.csv', [PAY_HEAD, ['15/11/2026', 'Bengaluru Brightminds Solutions LLP', 'DV/26-27/102', '162000', 'Received', 'Cash', '', 'net of TDS']]);
    await sync();
    const as26 = { rows: [{ deductor: 'Bengaluru Brightminds Solutions LLP', deductee: CLIENT, section: '194J', amount: '177000', tds: '1500', reference: '', date: '15/11/2026' }] };
    const a = await paper('tds', 'form 26AS extract.pdf');
    await fileTds(firmId, await docRow(a), factsOf('tds', as26));
    expect((await docRow(a)).result?.note).toMatch(/do not leave ₹1,500.00 short/);
    expect(await journals('TDS u/s 194J deducted by Bengaluru')).toEqual([]);
    const f16 = { rows: [{ deductor: 'Bengaluru Brightminds Solutions LLP', deductee: CLIENT, section: '194J', amount: '162000', tds: '15000', reference: 'DV/26-27/102', date: '15/11/2026' }] };
    const b = await paper('tds', 'Form16A Brightminds.pdf');
    await fileTds(firmId, await docRow(b), factsOf('tds', f16));
    await fileTds(firmId, await docRow(a), factsOf('tds', as26)); // 26AS again: still not added
    const j = await journals('TDS u/s 194J deducted by Bengaluru');
    console.log('P5+ TDS receivable →', j, (await docRow(b)).result?.note);
    expect(j).toEqual([['Cr Bengaluru Brightminds Solutions LLP 15000.00', 'Dr TDS Receivable 15000.00']]);
    expect(await balance('Bengaluru Brightminds Solutions LLP')).toBe(0);
  });

  it('P5+: customer TDS on an opening bill (not in the Ledger) posts from the receipt that came in net of it', async () => {
    await sheet('customer_payments', 'receipts erode.csv', [PAY_HEAD, ['09/10/2026', 'Erode Spinners Ltd', 'DV/26-27/041', '54000', 'Received', 'Cash', '', '']]);
    await sync();
    const as26 = { rows: [{ deductor: 'Erode Spinners Ltd', deductee: CLIENT, section: '194J', amount: '59000', tds: '5000', reference: '', date: '09/10/2026' }] };
    const a = await paper('tds', '26AS erode.pdf');
    await fileTds(firmId, await docRow(a), factsOf('tds', as26));
    expect(await journals('TDS u/s 194J deducted by Erode')).toEqual([['Cr Erode Spinners Ltd 5000.00', 'Dr TDS Receivable 5000.00']]);
  });

  it('P5+: GSTR-2B says ITC not available on a bill in Books → its input GST moves to ITC on Hold, once', async () => {
    await upload('purchase_bill', 'CloudDesk.pdf', [bill({ seller_name: 'CloudDesk SaaS Pvt Ltd', seller_gstin: '29AAHCC8812P1Z4', invoice_no: 'CDK/2611/0042', invoice_date: '01/11/2026', description: 'Team plan Nov 2026', taxable_value: '3,000.00', igst: '540.00', total: '3,540.00' })]);
    await sync();
    const b2 = { form: 'GSTR-2B', period: 'November 2026', summary: {}, invoices: [{ gstin: '29AAHCC8812P1Z4', party: 'CloudDesk SaaS Pvt Ltd', invoice_no: 'CDK/2611/0042', date: '01/11/2026', taxable: '3000', igst: '540', cgst: '', sgst: '', total: '3540', note: false, form: 'GSTR-2B', itc_available: 'no', reverse_charge: false }] };
    const id = await paper('gst_2b', 'GST 2B vs books nov working.pdf');
    await fileGst(firmId, await docRow(id), factsOf('gst', b2));
    await fileGst(firmId, await docRow(id), factsOf('gst', b2));
    expect(await journals('ITC on hold')).toEqual([['Cr Input IGST 540.00', 'Dr Input IGST - ITC on Hold 540.00']]);
  });
  it('P2: cash sale — payment list cash receipt first, then the invoice printed "Cash" → cash comes in once, customer settled', async () => {
    const list = await sheet('customer_payments', 'Payments & receipts Oct-Nov.csv', [PAY_HEAD, ['12/10/2026', 'Sri Murugan Traders', 'DV/26-27/103', '8024', 'Received', 'Cash', '', '']]);
    expect(list.out.state).toBe('entered');
    await sync();
    const inv = await upload('sales_invoice', 'DV_26-27_103.pdf', [bill({ seller_name: CLIENT, seller_gstin: GSTIN, buyer_name: 'Sri Murugan Traders', buyer_gstin: '', invoice_no: 'DV/26-27/103', invoice_date: '12/10/2026', description: 'Wireless keyboard & mouse combo', taxable_value: '6,800.00', cgst: '612.00', sgst: '612.00', total: '8,024.00', payment_printed: 'Cash' })]);
    expect(inv.out.state).toBe('entered');
    await sync();
    const cashIn = (await allLines()).filter((l) => l.ledger === 'Cash' && l.paise > 0 && /DV_26-27_103|Payments & receipts Oct-Nov/.test(l.narration));
    expect(cashIn.reduce((n, l) => n + l.paise, 0)).toBe(802_400);
    expect(await balance('Sri Murugan Traders')).toBe(0);
  });

  it('P2: cash sale — invoice printed "Cash" first, then the payment list row → the row is that money, nothing new', async () => {
    const inv = await upload('sales_invoice', 'DV_26-27_115.pdf', [bill({ seller_name: CLIENT, seller_gstin: GSTIN, buyer_name: 'Kovai Paper Mart', buyer_gstin: '', invoice_no: 'DV/26-27/115', invoice_date: '18/11/2026', description: 'Printer toner', taxable_value: '5,000.00', cgst: '450.00', sgst: '450.00', total: '5,900.00', payment_printed: 'Cash' })]);
    expect(inv.out.state).toBe('entered');
    await sync();
    const list = await sheet('customer_payments', 'receipts nov.csv', [PAY_HEAD, ['18/11/2026', 'Kovai Paper Mart', 'DV/26-27/115', '5900', 'Received', 'Cash', '', '']]);
    expect(list.out.state).toBe('entered');
    expect(await liveEntries(list.id)).toEqual([]);
    await sync();
    const cashIn = (await allLines()).filter((l) => l.ledger === 'Cash' && l.paise > 0 && /DV_26-27_115|receipts nov/.test(l.narration));
    expect(cashIn.reduce((n, l) => n + l.paise, 0)).toBe(590_000);
  });

  it('P2: a cash-book row whose only match is a handwritten petty voucher waiting in Review is entered; the slip is told it is that payment', async () => {
    const slip = await upload('expense_bill', 'petty voucher 19.jpg.pdf', [bill({ seller_name: '', buyer_name: '', buyer_gstin: '', invoice_date: '21/11/2026', description: 'auto fare - bank & GST office', total: '380.00', handwritten: true, payment_printed: 'Cash' })]);
    const [held] = await liveEntries(slip.id);
    expect(held?.reviewState).toBe('needs_review');
    const book = await sheet('cash_book', 'cash book oct-nov 2026.csv', [['Date', 'Particulars', 'Receipts', 'Payments'], ['21/11/2026', 'Conveyance — auto fare bank & GST office', '', '380']]);
    expect(book.out.state).toBe('entered');
    const [row] = await liveEntries(book.id);
    expect(row?.amountPaise).toBe(38_000);
    const after = (await withFirm(firmId, (tx) => tx.select().from(transactions).where(eq(transactions.id, held!.id))))[0]!;
    expect(after.reviewState).toBe('needs_review');
    expect(after.validationFlags).toContain('POSSIBLE_SAME_PAYMENT');
    expect((after.extractionRaw as { candidates?: string[] }).candidates).toContain(row!.id);
  });

  it('P5+: a GSTR-3B read before its invoices differs; when they arrive it is checked again, agrees, and the set-off posts once', async () => {
    g = await makeGroup(firmId, { clientName: 'Vetri Prints' }); // a client of its own: only this month's invoices
    await withFirm(firmId, (tx) => tx.update(clients).set({ gstin: '33AAKFV9999Q1Z1' }).where(eq(clients.id, g.clientId)));
    const r3b = { form: 'GSTR-3B', period: 'October 2026', invoices: [], summary: { outward_taxable: '60000', out_igst: '0', out_cgst: '5400', out_sgst: '5400', itc_igst: '0', itc_cgst: '0', itc_sgst: '0' } };
    const id = await paper('gst_return', 'GSTR3B_Oct26.pdf');
    await fileGst(firmId, await docRow(id), factsOf('gst', r3b));
    expect((await docRow(id)).result?.note).toMatch(/differ/);
    await upload('sales_invoice', 'DV-104.pdf', [bill({ seller_name: 'Vetri Prints', seller_gstin: '33AAKFV9999Q1Z1', buyer_name: 'Nilgiri Bakes & Foods', buyer_gstin: '33AAEFN3333B1Z5', invoice_no: 'VP/104', invoice_date: '14/10/2026', description: 'Brand design', taxable_value: '60,000.00', cgst: '5,400.00', sgst: '5,400.00', total: '70,800.00' })]);
    await sync();
    await recheckPending(firmId, g.clientId, (f, d) => enterDocument(f, d));
    await recheckPending(firmId, g.clientId, (f, d) => enterDocument(f, d));
    expect((await docRow(id)).result?.note).toMatch(/7 of 7 agree/);
    const j = await journals('GST set-off');
    console.log('P5+ 3B set-off →', j);
    expect(j.length).toBe(1);
    expect(await balance('Output CGST')).toBe(0);
  });
  it('P3: "CHQ WDL SELF" is cash taken out (Dr Cash / Cr Bank); a payment equal to the opening Outstanding Expenses is asked, not assumed', async () => {
    g = await makeGroup(firmId, { clientName: 'Vetri Labs' });
    const { fileOpeningBalances } = (await import(`${DE}/autoOpenings`)) as unknown as { fileOpeningBalances(f: string, c: string, n: string, s: { rows: string[][] }[], k: string): Promise<{ state: string }> };
    const TB = [['Trial Balance as on 30-09-2026'], ['Particulars', 'Debit', 'Credit'], ['Owner Capital', '', '25,000'], ['Outstanding Expenses', '', '9,500'], ['ICICI Bank', '34,500', ''], ['Grand Total', '34,500', '34,500']];
    expect((await fileOpeningBalances(firmId, g.clientId, 'Vetri Labs', [{ rows: TB }], 'trial_balance')).state).toBe('set');
    const csv = [
      'S No.,Value Date,Transaction Date,Cheque Number,Transaction Remarks,Withdrawal Amount (INR ),Deposit Amount (INR ),Balance (INR )',
      '1,11/10/2026,11/10/2026,-,UPI/628522871430/CEB COIMBATORE/ceb.cbe@vcbl,9500.00,0.00,25000.00',
      '2,14/10/2026,14/10/2026,000231,CHQ WDL SELF 000231,20000.00,0.00,5000.00',
    ].join('\n');
    const statementId = randomUUID(), fileName = 'Oct 2026 stmt.csv';
    const fileKey = keys.statement(firmId, statementId, fileName);
    await putObject(fileKey, Buffer.from(csv), 'text/csv');
    await withFirm(firmId, async (tx) => {
      // The account the openings made, picked for this statement (as a person does on the Bank statements page).
      const [acct] = (await tx.select().from(bankAccounts).where(and(eq(bankAccounts.clientId, g.clientId), eq(bankAccounts.kind, 'bank')))).length
        ? await tx.select().from(bankAccounts).where(and(eq(bankAccounts.clientId, g.clientId), eq(bankAccounts.kind, 'bank')))
        : await tx.insert(bankAccounts).values({ firmId, clientId: g.clientId, kind: 'bank', bankName: 'ICICI Bank', last4: null }).returning();
      await tx.insert(bankStatements).values({ id: statementId, firmId, clientId: g.clientId, bankName: 'Unknown', fileKey, fileName, source: 'upload', parseStatus: 'queued', uploadedBy: 'test', bankAccountId: acct!.id });
      await tx.insert(clientDocuments).values({ id: randomUUID(), firmId, clientId: g.clientId, fileName, mime: 'text/csv', bytes: csv.length, fileKey, status: 'sorted', docType: 'bank_statement', typeSource: 'ai', statementId });
    });
    expect(await statementIntake(firmId, statementId)).toMatchObject({ status: 'parsed', inserted: 2 });
    const { reconcile } = await import('./processors/reconcile');
    await reconcile(firmId, { clientId: g.clientId });
    await sync();
    const lines = await allLines();
    console.log('P3 →', lines.map((l) => l.line));
    // Nothing matches either line: no voucher, not even in Suspense. Once a person approves the withdrawal it is booked.
    expect(await balance('Cash')).toBe(0);
    expect(lines.filter((l) => l.ledger === 'Suspense A/c')).toEqual([]);
    await withFirm(firmId, (tx) => tx.update(transactions).set({ reviewState: 'approved', reviewedBy: 'test' }).where(and(eq(transactions.clientId, g.clientId), eq(transactions.amountPaise, 2_000_000))));
    await sync();
    expect(await balance('Cash')).toBe(2_000_000);
    const ceb = (await withFirm(firmId, (tx) => tx.select().from(transactions).where(and(eq(transactions.clientId, g.clientId), eq(transactions.amountPaise, 950_000)))))[0]!;
    expect(ceb.remarks).toMatch(/opening Outstanding Expenses/);
  });
  it('P4: register prints cost, life (months) and status only → monthly SLM depreciation to Accumulated Depreciation; the printer sold on a sales invoice leaves Sales for the asset, once', async () => {
    g = await makeGroup(firmId, { clientName: 'Vetri Assets' });
    await withFirm(firmId, (tx) => tx.update(clients).set({ gstin: '33AAKFV7777A1Z3' }).where(eq(clients.id, g.clientId)));
    const { fileOpeningBalances } = (await import(`${DE}/autoOpenings`)) as unknown as { fileOpeningBalances(f: string, c: string, n: string, s: { rows: string[][] }[], k: string): Promise<{ state: string }> };
    const TB = [['Trial Balance as on 30-09-2026'], ['Particulars', 'Debit', 'Credit'], ['Fixed Assets', '', ''], ['Computers & Peripherals', '3,40,000', ''], ['Furniture & Fixtures', '1,50,000', ''],
      ['Accumulated Depreciation - Computers', '', '1,74,444.36'], ['Accumulated Depreciation - Furniture', '', '37,500'], ['Owner Capital', '', '2,78,055.64'], ['Grand Total', '4,90,000', '4,90,000']];
    expect((await fileOpeningBalances(firmId, g.clientId, 'Vetri Assets', [{ rows: TB }], 'trial_balance')).state).toBe('set');
    // The printer's sale, on an ordinary sales invoice; a bill on 30 Nov closes November.
    await upload('sales_invoice', 'printer sale invoice.pdf', [bill({ seller_name: 'Vetri Assets', seller_gstin: '33AAKFV7777A1Z3', buyer_name: 'Sri Murugan Traders', buyer_gstin: '', invoice_no: 'VA/A01', invoice_date: '20/11/2026', description: 'Used laser printer (fixed asset sale)', taxable_value: '8,000.00', cgst: '720.00', sgst: '720.00', total: '9,440.00' })]);
    await upload('expense_bill', 'power nov.pdf', [bill({ seller_name: 'TNEB', invoice_no: 'EB/11', invoice_date: '30/11/2026', description: 'Electricity November', total: '1,200.00' })]);
    await sync();
    const facts = { as_of: '30-09-2026', period_from: '', method: 'SLM', method_note: 'SLM, monthly; month of purchase counts, month of sale does not', disposals: [], assets: [
      { name: 'Desktop computers i5 (6 nos)', block: 'Computers & Peripherals', acquired: '01/04/2025', cost: '300000', life_months: '36', acc_dep: '75000', status: 'In use', opening: '', additions: '', deletions: '', rate: '', depreciation: '', closing: '' },
      { name: 'Laser printer (network, A4)', block: 'Computers & Peripherals', acquired: '01/12/2024', cost: '40000', life_months: '36', acc_dep: '24444.42', status: 'Sold 20/11/2026', opening: '', additions: '', deletions: '', rate: '', depreciation: '', closing: '' },
      { name: 'Office furniture (reception & cabins)', block: 'Furniture & Fixtures', acquired: '01/04/2024', cost: '150000', life_months: '120', acc_dep: '37500', status: 'In use', opening: '', additions: '', deletions: '', rate: '', depreciation: '', closing: '' },
    ] };
    const id = await paper('asset_register', 'Fixed asset register.pdf');
    await fileAssetsDoc(firmId, await docRow(id), factsOf('assets', facts)); // gives the waiting invoice its cost and depreciation
    await sync();
    await fileAssetsDoc(firmId, await docRow(id), factsOf('assets', facts)); // read again: nothing twice
    await sync();
    console.log('P4 →', (await docRow(id)).result?.note);
    // Oct: 8,333.33 + 1,111.11 + 1,250.00; Nov: 8,333.33 + 1,250.00 (the printer's month of sale does not count).
    expect(await balance('Depreciation')).toBe(833_333 * 2 + 111_111 + 125_000 * 2);
    // Movements in the period (balance() adds voucher lines; the openings stay as set): closing Acc Dep Computers =
    // 1,74,444.36 + 17,777.77 − 25,555.53 = 1,66,666.60; Furniture 37,500 + 2,500.
    expect(await balance('Accumulated Depreciation - Computers')).toBe(-(833_333 * 2 + 111_111) + (2_444_442 + 111_111));
    expect(await balance('Accumulated Depreciation - Furniture')).toBe(-250_000);
    expect(await balance('Loss on Sale of Assets')).toBe(644_447); // 8,000 against book value 14,444.47
    expect(await balance('Computers & Peripherals')).toBe(-4_000_000); // the printer's cost leaves the block
    expect(await balance('Sales')).toBe(0);
  });
  it('P6: the client\'s debit note to a customer it already sells to (no reason printed) posts as a supplementary sale, not held', async () => {
    g = await makeGroup(firmId, { clientName: 'Vetri Media' });
    await withFirm(firmId, (tx) => tx.update(clients).set({ gstin: '33AAKFV5555M1Z8' }).where(eq(clients.id, g.clientId)));
    const seller = { seller_name: 'Vetri Media', seller_gstin: '33AAKFV5555M1Z8', buyer_name: 'Kerala Coir Exports', buyer_gstin: '32AAFFK1234C1Z0' };
    await upload('sales_invoice', 'DV105_KeralaCoir.pdf', [bill({ ...seller, invoice_no: 'VM/105', invoice_date: '22/10/2026', description: 'Digital marketing campaign', taxable_value: '40,000.00', igst: '7,200.00', total: '47,200.00' })]);
    const dn = await upload('debit_note', 'debit note kerala coir.pdf', [bill({ ...seller, invoice_no: 'VM/DN/001', invoice_date: '18/11/2026', description: 'Additional creatives', taxable_value: '3,000.00', igst: '540.00', total: '3,540.00', is_credit_or_debit_note: true, note_reason: '' })]);
    const [e] = await liveEntries(dn.id);
    expect(e?.reviewState).toBe('auto_approved');
    expect(e?.billKind).toBe('sale');
    await sync();
    expect(await balance('Kerala Coir Exports')).toBe(4_720_000 + 354_000);
  });
  it('P7: a previous year\'s trial balance (31-03-2026) after valid openings (30-09-2026) is a reference paper; openings unchanged', async () => {
    g = await makeGroup(firmId, { clientName: 'Vetri Studio' });
    const { fileOpeningBalances } = (await import(`${DE}/autoOpenings`)) as unknown as { fileOpeningBalances(f: string, c: string, n: string, s: { rows: string[][] }[], k: string): Promise<{ state: string; note: string }> };
    const tb = (d: string, cash: string) => [[`Trial Balance as on ${d}`], ['Particulars', 'Debit', 'Credit'], ['Cash', cash, ''], ['Owner Capital', '', cash], ['Grand Total', cash, cash]];
    expect((await fileOpeningBalances(firmId, g.clientId, 'Vetri Studio', [{ rows: tb('30-09-2026', '25,000') }], 'trial_balance')).state).toBe('set');
    const old = await fileOpeningBalances(firmId, g.clientId, 'Vetri Studio', [{ rows: tb('31-03-2026', '10,000') }], 'trial_balance');
    expect(old.state).toBe('reference');
    expect(old.note).toMatch(/previous-year reference/);
  });
});
