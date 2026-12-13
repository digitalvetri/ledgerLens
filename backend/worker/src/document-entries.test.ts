/**
 * Client Documents → Ledger: each invoice on a sorted document becomes one entry (sale / purchase / note by the
 * client's side), the same invoice is never entered twice, problems wait in Review, and a re-read replaces.
 */
import { randomUUID } from 'node:crypto';
import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { writeMockPdf } from '@ledgerlens/core/mockpdf';
import { MockInvoiceExtractor } from '@ledgerlens/core/invoice-extractor';
import type { InvoiceRaw } from '@ledgerlens/core/invoice-rows';
import { captures, clientDocuments, clients, closeAppDb, eq, transactions, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { keys, putObject } from '@ledgerlens/server';
import { enterDocument } from './processors/document-entries';

let firmId: string;
let clientId: string;
let groupId: string;
const extractor = new MockInvoiceExtractor();
const GSTIN = '33AAACL1234F1Z5';

beforeAll(async () => {
  ({ firmId } = await makeFirm());
  ({ clientId, groupId } = await makeGroup(firmId, { clientName: 'Lens Enterprises' }));
  await withFirm(firmId, (tx) => tx.update(clients).set({ gstin: GSTIN }).where(eq(clients.id, clientId)));
});
afterAll(async () => {
  await closeAppDb();
});

const inv = (o: Partial<InvoiceRaw>): InvoiceRaw => ({
  seller_name: 'Lens Enterprises', seller_gstin: GSTIN, buyer_name: 'Kumar Yarns', buyer_gstin: '33AAKFK5678G1Z2', invoice_no: 'LE/1',
  invoice_date: '04/11/2026', hsn: '', description: 'Cotton yarn', taxable_value: '10,000.00', cgst: '900.00', sgst: '900.00', igst: '',
  cess: '', round_off: '', total: '11,800.00', is_credit_or_debit_note: false, ...o,
});
async function doc(docType: string, invoices: InvoiceRaw[]) {
  const id = randomUUID();
  const fileName = `${docType}-${id.slice(0, 4)}.pdf`;
  const body = await writeMockPdf({ invoices });
  const key = keys.document(firmId, clientId, id, fileName);
  await putObject(key, body, 'application/pdf');
  await withFirm(firmId, (tx) => tx.insert(clientDocuments).values({ id, firmId, clientId, fileName, mime: 'application/pdf', bytes: body.length, fileKey: key, status: 'sorted', docType, typeSource: 'ai' }));
  return id;
}
const entriesOf = (documentId: string) => withFirm(firmId, (tx) => tx.select().from(transactions).where(eq(transactions.documentId, documentId)));

describe('documents into the Ledger', () => {
  it('a sales PDF with two invoices makes two sale entries with their GST', async () => {
    const id = await doc('sales_invoice', [inv({ invoice_no: 'LE/1' }), inv({ invoice_no: 'LE/2', buyer_name: 'Raj Mills', buyer_gstin: '33AABCR2222B1Z3' })]);
    expect(await enterDocument(firmId, id, { extractor })).toMatchObject({ state: 'entered', entries: 2, duplicates: 0, review: 0 });
    const rows = await entriesOf(id);
    expect(rows.map((r) => [r.billKind, r.direction, r.partyName, r.billNo, r.amountPaise, r.reviewState]).sort()).toEqual([
      ['sale', 'inflow', 'Kumar Yarns', 'LE/1', 1_180_000, 'auto_approved'],
      ['sale', 'inflow', 'Raj Mills', 'LE/2', 1_180_000, 'auto_approved'],
    ]);
    expect(rows[0]!.billTax).toMatchObject({ taxablePaise: 1_000_000, cgstPaise: 90_000, sgstPaise: 90_000 });
    expect((await withFirm(firmId, (tx) => tx.select().from(clientDocuments).where(eq(clientDocuments.id, id))))[0]!.result).toEqual({ entries: 2, duplicates: 0 });
  });

  it('the same invoice uploaded again is not entered twice', async () => {
    const id = await doc('sales_invoice', [inv({ invoice_no: 'LE/1' })]);
    expect(await enterDocument(firmId, id, { extractor })).toMatchObject({ entries: 0, duplicates: 1 });
  });

  it('a purchase bill (client is the buyer) and a supplier credit note', async () => {
    const supplier = { seller_name: 'Ravi Traders', seller_gstin: '33AAAFR1111A1Z1', buyer_name: 'Lens Enterprises', buyer_gstin: GSTIN };
    const id = await doc('purchase_bill', [inv({ ...supplier, invoice_no: 'RT/77' })]);
    await enterDocument(firmId, id, { extractor });
    expect((await entriesOf(id))[0]).toMatchObject({ billKind: 'purchase', direction: 'outflow', partyName: 'Ravi Traders' });
    const cn = await doc('credit_note', [inv({ ...supplier, invoice_no: 'CN/3', is_credit_or_debit_note: true })]);
    await enterDocument(firmId, cn, { extractor });
    expect((await entriesOf(cn))[0]).toMatchObject({ billKind: 'purchase_return', direction: 'inflow' });
  });

  it('an invoice that does not add up waits in Review with the reason', async () => {
    const id = await doc('sales_invoice', [inv({ invoice_no: 'LE/9', total: '12,500.00' })]);
    expect(await enterDocument(firmId, id, { extractor })).toMatchObject({ entries: 1, review: 1 });
    expect((await entriesOf(id))[0]).toMatchObject({ reviewState: 'needs_review', validationFlags: ['INVOICE_TAX_MISMATCH'] });
  });

  it('reading the document again replaces its entries instead of adding more', async () => {
    const id = await doc('sales_invoice', [inv({ invoice_no: 'LE/20' })]);
    await enterDocument(firmId, id, { extractor });
    await enterDocument(firmId, id, { extractor });
    const rows = await entriesOf(id);
    expect(rows.filter((r) => r.reviewState !== 'rejected')).toHaveLength(1);
  });

  it('supporting documents (stock, orders…) are kept, with no entry', async () => {
    const id = await doc('stock', []);
    expect(await enterDocument(firmId, id, { extractor })).toMatchObject({ state: 'entered' });
    expect(await entriesOf(id)).toHaveLength(0);
    const [d] = await withFirm(firmId, (tx) => tx.select().from(clientDocuments).where(eq(clientDocuments.id, id)));
    expect(d!.result).toMatchObject({ filed: 'reference' });
  });

  it('the same file already sent on WhatsApp: its entry waits in Review as a likely duplicate', async () => {
    const id = await doc('sales_invoice', [inv({ invoice_no: 'WA/9', total: '11,800.00' })]);
    const [d] = await withFirm(firmId, (tx) => tx.select().from(clientDocuments).where(eq(clientDocuments.id, id)));
    const sha = d!.sha256 ?? randomUUID().replace(/-/g, '');
    await withFirm(firmId, async (tx) => {
      await tx.update(clientDocuments).set({ sha256: sha }).where(eq(clientDocuments.id, id));
      const [c] = await tx.insert(captures).values({ firmId, clientId, clientGroupId: groupId, waMessageId: `X${randomUUID().slice(0, 6)}`, messageTs: new Date(), status: 'extracted', imageSha256: sha }).returning();
      await tx.insert(transactions).values({ firmId, clientId, clientGroupId: groupId, captureId: c!.id, shortId: randomUUID().slice(0, 8), amountPaise: 1_180_000, txnAt: new Date(), direction: 'inflow', txnStatus: 'success', reviewState: 'auto_approved' });
    });
    await enterDocument(firmId, id, { extractor });
    const [row] = await entriesOf(id);
    expect(row!.validationFlags).toContain('DUP_IMAGE_SIMILAR');
    expect(row!.reviewState).toBe('needs_review');
  });

  async function register(docType: string, fileName: string, body: Buffer, mime = 'text/csv') {
    const id = randomUUID();
    const key = keys.document(firmId, clientId, id, fileName);
    await putObject(key, body, mime);
    await withFirm(firmId, (tx) => tx.insert(clientDocuments).values({ id, firmId, clientId, fileName, mime, bytes: body.length, fileKey: key, status: 'sorted', docType, typeSource: 'ai' }));
    return id;
  }
  const live = async (id: string) => (await entriesOf(id)).filter((r) => r.reviewState !== 'rejected');
  const resultOf = async (id: string) => (await withFirm(firmId, (tx) => tx.select().from(clientDocuments).where(eq(clientDocuments.id, id))))[0]!.result;

  it('a sales register (CSV): a row already in the Ledger is checked, a row that is not is entered once', async () => {
    const first = await doc('sales_invoice', [inv({ invoice_no: 'RG/1', buyer_name: 'Velan Mills', buyer_gstin: '33AABCV1111A1Z5' })]);
    await enterDocument(firmId, first, { extractor });
    const body = Buffer.from(['Sales Register Nov 2026', 'Date,Invoice No,Customer,GSTIN,Taxable Value,CGST,SGST,IGST,Invoice Total',
      '05/11/2026,RG/1,Velan Mills,33AABCV1111A1Z5,"10,000.00",900,900,,"11,800.00"',
      '06/11/2026,RG/2,Kaveri Traders,29AABCK2222B1Z6,5000,,,900,5900', '07/11/2026,,Cash Counter,,100,,,,100', 'Total,,,,15100,900,900,900,17800'].join('\n'));
    const id = await register('sales_register', 'sales-register.csv', body);
    expect(await enterDocument(firmId, id, { extractor })).toMatchObject({ state: 'entered', entries: 1 });
    expect((await live(id)).map((r) => [r.billKind, r.billNo, r.partyName, r.amountPaise, r.reviewState])).toEqual([['sale', 'RG/2', 'Kaveri Traders', 590_000, 'auto_approved']]);
    // The row with no invoice number cannot be told apart from a later copy: reported, not entered.
    expect(await resultOf(id)).toMatchObject({ entries: 1, recon: { rows: 3, matched: 1, missing: ['(no number) Cash Counter ₹100.00'] } });
    // Read again (a retry), and the same list sent again: still one live entry.
    await enterDocument(firmId, id, { extractor });
    expect(await live(id)).toHaveLength(1);
    const again = await register('sales_register', 'again.csv', body);
    await enterDocument(firmId, again, { extractor });
    expect(await live(again)).toHaveLength(0);
    expect(await resultOf(again)).toMatchObject({ filed: 'reconciled', recon: { rows: 3, matched: 2 } });
  });

  it('a purchase register (Excel, two months, notes as minus rows): every sheet is entered; bills arriving later join their rows', async () => {
    const wb = new ExcelJS.Workbook();
    const head = ['Date', 'Supplier', 'GSTIN', 'Bill No', 'Taxable Value', 'CGST', 'SGST', 'IGST', 'Total', 'Type'];
    const oct = wb.addWorksheet('Oct'); const nov = wb.addWorksheet('Nov'); const sales = wb.addWorksheet('Sales');
    oct.addRows([head, ['03-10-2026', 'Covai Computers', '33AAHFC1187L1Z3', 'CC/1187', 165000, 14850, 14850, 0, 194700, 'Capital goods'],
      ['18-10-2026', 'Sai Stationery Mart', 'Unregistered', 'SSM-0457', 10800, 0, 0, 0, 10800, 'Goods/Services']]);
    nov.addRows([head, [new Date(Date.UTC(2026, 10, 18)), 'Delhi Distributors', '07AADCD4471Q1Z8', 'DD/4630', 16500, 0, 0, 2970, 19470, 'Goods/Services'],
      ['19-11-2026', 'Delhi Distributors', '07AADCD4471Q1Z8', 'PDN/001', -9000, 0, 0, -1620, -10620, 'Note']]);
    sales.addRows([['Date', 'Customer', 'Invoice No', 'Total'], ['01-11-2026', 'Someone', 'S/1', 500]]);
    const id = await register('purchase_register', 'Purchase reg.xlsx', Buffer.from(await wb.xlsx.writeBuffer()), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    expect(await enterDocument(firmId, id, { extractor })).toMatchObject({ entries: 4, duplicates: 0, review: 0 });
    const rows = await live(id);
    expect(rows.map((r) => [r.billNo, r.billKind, r.direction, r.amountPaise, r.reviewState, r.validationFlags]).sort()).toEqual([
      ['CC/1187', 'purchase', 'outflow', 19_470_000, 'auto_approved', []],
      ['DD/4630', 'purchase', 'outflow', 1_947_000, 'auto_approved', []],
      ['PDN/001', 'purchase_return', 'inflow', 1_062_000, 'auto_approved', []],
      ['SSM-0457', 'purchase', 'outflow', 1_080_000, 'auto_approved', []],
    ]);
    expect(rows.find((r) => r.billNo === 'CC/1187')!.billTax).toMatchObject({ asset: true, cgstPaise: 1_485_000 });
    expect((await resultOf(id))!.note).toMatch(/4 entered from the register.*sheet not read.*Sales/);

    // The bills themselves, later: an expense bill and the asset's bill. Same entries, now with the bill's details.
    const buyer = { buyer_name: 'Lens Enterprises', buyer_gstin: GSTIN };
    const exp = await doc('expense_bill', [inv({ ...buyer, seller_name: 'Sai Stationery Mart', seller_gstin: '', invoice_no: 'SSM-0457', invoice_date: '18/10/2026', description: 'Office stationery', taxable_value: '10,800.00', cgst: '', sgst: '', total: '10,800.00' })]);
    expect(await enterDocument(firmId, exp, { extractor })).toMatchObject({ entries: 0, merged: 1 });
    const asset = await doc('purchase_bill', [inv({ ...buyer, seller_name: 'Covai Computers', seller_gstin: '33AAHFC1187L1Z3', invoice_no: 'CC/1187', invoice_date: '03/10/2026', description: 'Dell laptops', taxable_value: '1,65,000.00', cgst: '14,850.00', sgst: '14,850.00', total: '1,94,700.00' })]);
    expect(await enterDocument(firmId, asset, { extractor })).toMatchObject({ entries: 0, merged: 1 });
    expect(await live(exp)).toMatchObject([{ id: rows.find((r) => r.billNo === 'SSM-0457')!.id, billKind: 'expense' }]);
    expect(await live(asset)).toMatchObject([{ id: rows.find((r) => r.billNo === 'CC/1187')!.id, billTax: { asset: true, assetName: 'Dell laptops' } }]);
    // The register read once more finds those two in the Ledger and enters nothing twice.
    await enterDocument(firmId, id, { extractor });
    const all = await withFirm(firmId, (tx) => tx.select().from(transactions).where(eq(transactions.clientId, clientId)));
    for (const no of ['CC/1187', 'SSM-0457', 'DD/4630', 'PDN/001']) expect(all.filter((t) => t.billNo === no && !['rejected', 'duplicate'].includes(t.reviewState))).toHaveLength(1);
  });
});

