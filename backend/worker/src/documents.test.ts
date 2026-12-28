/**
 * Client Documents: every kind of file is kept; readable ones are sorted, the rest land in "Can't read" with a reason,
 * and a ZIP is unpacked into its own documents.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import PDFDocument from 'pdfkit';
import sharp from 'sharp';
import { MockDocumentSorter, type DocSortResult, type DocumentSorter } from '@ledgerlens/core/documents';
import { clientDocuments, clients, closeAppDb, eq, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { keys, putObject } from '@ledgerlens/server';
import { sortDocument } from './processors/documents';

let firmId: string;
let clientId: string;
const sorter = new MockDocumentSorter();

beforeAll(async () => {
  ({ firmId } = await makeFirm());
  ({ clientId } = await makeGroup(firmId));
});
afterAll(async () => {
  await closeAppDb();
});

function pdf(text: string, opts: PDFKit.PDFDocumentOptions = {}): Promise<Buffer> {
  return new Promise((resolve) => {
    const d = new PDFDocument(opts);
    const parts: Buffer[] = [];
    d.on('data', (b: Buffer) => parts.push(b));
    d.on('end', () => resolve(Buffer.concat(parts)));
    d.text(text);
    d.end();
  });
}
async function xlsx(rows: string[][]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Sheet1');
  for (const r of rows) ws.addRow(r);
  return Buffer.from(await wb.xlsx.writeBuffer());
}
async function docx(text: string): Promise<Buffer> {
  const z = new JSZip();
  z.file('word/document.xml', `<w:document><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`);
  return z.generateAsync({ type: 'nodebuffer' });
}

async function upload(fileName: string, body: Buffer, mime = 'application/octet-stream') {
  const id = randomUUID();
  const key = keys.document(firmId, clientId, id, fileName);
  await putObject(key, body, mime);
  await withFirm(firmId, (tx) => tx.insert(clientDocuments).values({ id, firmId, clientId, fileName, mime, bytes: body.length, fileKey: key }));
  return id;
}
const row = async (id: string) => (await withFirm(firmId, (tx) => tx.select().from(clientDocuments).where(eq(clientDocuments.id, id))))[0]!;

describe('sorting uploaded documents', () => {
  it('readable files are sorted by kind', async () => {
    const cases: [string, Buffer, string, string][] = [
      ['HDFC Bank statement Nov.pdf', await pdf('Statement of account'), 'application/pdf', 'bank_statement'],
      ['Trial Balance 2025-26.xlsx', await xlsx([['Ledger', 'Debit', 'Credit'], ['Cash', '1000', '']]), '', 'trial_balance'],
      ['loan sanction letter.docx', await docx('Loan of Rs 5,00,000 sanctioned'), '', 'loan'],
      ['GSTR-3B Oct.csv', Buffer.from('Description,IGST\nOutward supplies,100\n'), 'text/csv', 'gst_return'],
      ['sales invoice 101.jpg', await sharp({ create: { width: 40, height: 40, channels: 3, background: '#fff' } }).jpeg().toBuffer(), 'image/jpeg', 'sales_invoice'],
    ];
    for (const [name, body, mime, want] of cases) {
      const id = await upload(name, body, mime);
      expect(await sortDocument(firmId, id, { sorter }), name).toMatchObject({ status: 'sorted' });
      expect((await row(id)).docType, name).toBe(want);
    }
  });

  it('a GST portal export (Invoice Number + Status "No Action") is not taken as client clarifications', async () => {
    const body = await xlsx([
      ['Recipient GSTIN', 'Trade/Legal Name', 'Invoice Number', 'Invoice Date', 'Total Invoice Value', 'Status', 'Remarks by Recipient'],
      ['33ABCCA5642A1ZB', 'AR Scraps', 'AT/SL/26-27/850', '29/10/2026', '67112.50', 'No Action', 'No remarks available'],
    ]);
    const id = await upload('GSTR1 Oct.xlsx', body);
    await sortDocument(firmId, id, { sorter });
    expect((await row(id)).docType).not.toBe('client_clarifications');
    // A real answers sheet is still known by its columns.
    const ans = await upload('answers.xlsx', await xlsx([['Bill No', 'Action'], ['INV-1', 'approve']]));
    await sortDocument(firmId, ans, { sorter });
    expect((await row(ans)).docType).toBe('client_clarifications');
  });

  it('a readable file of no known kind waits in "Needs check"', async () => {
    const id = await upload('notes.txt', Buffer.from('meeting at 4pm'), 'text/plain');
    expect(await sortDocument(firmId, id, { sorter })).toMatchObject({ status: 'needs_check' });
    expect((await row(id)).reason).toMatch(/pick its type/);
  });

  it('a file the AI is sure is none of the known kinds is kept as "Other" — not sent to a person, not dropped', async () => {
    const sure = { sort: async () => ({ docType: 'other' as const, confidence: 0.95, readable: true, unreadableReason: '', period: '', party: '', summary: 'A wedding invitation', model: 'mock', costMicroUsd: 0 }) };
    const id = await upload('invite.txt', Buffer.from('You are invited'), 'text/plain');
    expect(await sortDocument(firmId, id, { sorter: sure })).toMatchObject({ status: 'sorted' });
    expect(await row(id)).toMatchObject({ docType: 'other', status: 'sorted' });
  });

  it('files that cannot be read go to "Can\'t read" with the reason, and are kept', async () => {
    const cases: [string, Buffer, RegExp][] = [
      ['statement locked.pdf', await pdf('secret', { userPassword: 'x1', ownerPassword: 'y2' }), /Password-protected PDF/],
      ['broken.pdf', Buffer.from('%PDF-1.4 garbage'), /damaged/],
      ['photo.png', Buffer.from('not really a png'), /photo is damaged/],
      ['ledger.xls', Buffer.from([0xd0, 0xcf, 0x11, 0xe0]), /Old Excel format/],
      ['drawing.dwg', Buffer.from('AC1027'), /Unknown file format \(\.dwg\)/],
      ['empty.csv', Buffer.alloc(0), /empty/],
    ];
    for (const [name, body, reason] of cases) {
      const id = await upload(name, body);
      expect(await sortDocument(firmId, id, { sorter }), name).toMatchObject({ status: 'cant_read' });
      const r = await row(id);
      expect(r.status, name).toBe('cant_read');
      expect(r.reason, name).toMatch(reason);
      expect(r.fileKey, name).toBeTruthy(); // the file stays stored
    }
  });

  it('a ZIP is unpacked: each file inside becomes its own document', async () => {
    const z = new JSZip();
    z.file('Nov/Cash book Nov.csv', 'Date,Particulars,Dr,Cr\n');
    z.file('Nov/purchase bill 12.pdf', await pdf('Tax invoice'));
    z.file('__MACOSX/._junk', 'x');
    z.file('.DS_Store', 'x');
    const id = await upload('November files.zip', await z.generateAsync({ type: 'nodebuffer' }), 'application/zip');
    expect(await sortDocument(firmId, id, { sorter })).toMatchObject({ status: 'unpacked' });
    const zip = await row(id);
    expect(zip).toMatchObject({ status: 'sorted', docType: 'zip_folder', summary: '2 files taken out of the ZIP' });
    const kids = await withFirm(firmId, (tx) => tx.select().from(clientDocuments).where(eq(clientDocuments.parentId, id)));
    expect(kids.map((k) => k.fileName).sort()).toEqual(['Cash book Nov.csv', 'purchase bill 12.pdf']);
    for (const k of kids) await sortDocument(firmId, k.id, { sorter });
    const after = await withFirm(firmId, (tx) => tx.select().from(clientDocuments).where(eq(clientDocuments.parentId, id)));
    expect(Object.fromEntries(after.map((k) => [k.fileName, k.docType]))).toEqual({ 'Cash book Nov.csv': 'cash_book', 'purchase bill 12.pdf': 'purchase_bill' });
  });

  it('a type named by a person is kept when the file is read again', async () => {
    const id = await upload('scan 0042.pdf', await pdf('random'), 'application/pdf');
    await withFirm(firmId, (tx) => tx.update(clientDocuments).set({ docType: 'tds', typeSource: 'person', status: 'uploaded' }).where(eq(clientDocuments.id, id)));
    expect(await sortDocument(firmId, id, { sorter })).toMatchObject({ status: 'sorted' });
    expect(await row(id)).toMatchObject({ docType: 'tds', typeSource: 'person' });
  });

  it('a "sales invoice" whose customer is the client itself is its purchase bill: corrected (sure → sorted; unsure → a check)', async () => {
    const [cl] = await withFirm(firmId, (tx) => tx.select({ name: clients.name }).from(clients).where(eq(clients.id, clientId)));
    const fixed: DocSortResult = { docType: 'sales_invoice', confidence: 0.93, readable: true, unreadableReason: '', period: '15 Nov 2026', party: `${cl!.name.toUpperCase()} ENTERPRISES`, summary: 'Tax invoice', model: 'test', costMicroUsd: 0 };
    const ai: DocumentSorter = { sort: async () => fixed };
    const id = await upload('photo 3.jpg', await sharp({ create: { width: 20, height: 20, channels: 3, background: '#fff' } }).jpeg().toBuffer(), 'image/jpeg');
    expect(await sortDocument(firmId, id, { sorter: ai })).toMatchObject({ status: 'sorted' });
    expect(await row(id)).toMatchObject({ docType: 'purchase_bill', status: 'sorted' });
    const unsure: DocumentSorter = { sort: async () => ({ ...fixed, confidence: 0.6 }) };
    const id2 = await upload('photo 4.jpg', await sharp({ create: { width: 20, height: 20, channels: 3, background: '#eee' } }).jpeg().toBuffer(), 'image/jpeg');
    expect(await sortDocument(firmId, id2, { sorter: unsure })).toMatchObject({ status: 'needs_check' });
    expect(await row(id2)).toMatchObject({ docType: 'purchase_bill', status: 'needs_check' });
    expect((await row(id2)).reason).toMatch(/Made out to .* itself, so sorted as (a )?purchase bill/);
  });
});

describe('a register the AI cannot name is known by its columns (Digital Vetri run, 2026-12-10)', () => {
  const other = { sort: async () => ({ docType: 'other', confidence: 0.8, readable: true, unreadableReason: '', period: '', party: '', summary: '', model: 'mock', costMicroUsd: 0 }) } as unknown as typeof sorter;
  it('a sheet with invoice rows and a Customer column is a sales register; with a Supplier column a purchase register', async () => {
    const head = (party: string) => ['Invoice No', 'Invoice Date', party, 'GSTIN', 'Taxable Value', 'CGST', 'SGST', 'IGST', 'Total'];
    const rows = [['DV/101', '05/10/2026', 'Erode Textiles', '33AABCE1234F1Z5', '50000', '4500', '4500', '', '59000'], ['DV/102', '12/10/2026', 'Kerala Coir Exports', '32AAFFK1234C1Z0', '40000', '', '', '7200', '47200']];
    const s = await upload('Oct workings.xlsx', await xlsx([head('Customer Name'), ...rows]));
    await sortDocument(firmId, s, { sorter: other });
    expect((await row(s)).docType).toBe('sales_register');
    const p = await upload('Oct list.xlsx', await xlsx([head('Supplier Name'), ...rows]));
    await sortDocument(firmId, p, { sorter: other });
    expect((await row(p)).docType).toBe('purchase_register');
    // A name that says "purchase" (read as a purchase bill by name) does not hide the list.
    const named = await upload('Purchase reg Oct-Nov.xlsx', await xlsx([head('Supplier'), ...rows, ['DV/103', '13/10/2026', 'Third', '', '1', '', '', '', '1']]));
    await sortDocument(firmId, named, { sorter: other });
    expect((await row(named)).docType).toBe('purchase_register');
    // The party heading only says "Name": the sheet's own name, the caption or the file's name says which list it is.
    const plain = ['DATE', 'INVOICE NO', 'NAME', 'PROJECT', 'TAXABLE VALUE', 'TOTAL'];
    const lines = [['05/10/2026', 'A/1', 'Erode Textiles', 'Design', '100', '100'], ['12/10/2026', 'A/2', 'Kerala Coir', 'Print', '200', '200']];
    const kindOf = async (file: string, sheet: string, description?: string) => {
      const wb = new ExcelJS.Workbook();
      wb.addWorksheet(sheet).addRows([plain, ...lines]);
      const id = await upload(file, Buffer.from(await wb.xlsx.writeBuffer()));
      if (description) await withFirm(firmId, (tx) => tx.update(clientDocuments).set({ description }).where(eq(clientDocuments.id, id)));
      await sortDocument(firmId, id, { sorter: other });
      return (await row(id)).docType;
    };
    expect(await kindOf('Acme.xlsx', 'Sales')).toBe('sales_register');
    expect(await kindOf('Acme 2.xlsx', 'Purchase')).toBe('purchase_register');
    expect(await kindOf('Acme 3.xlsx', 'Sheet1', 'Sales')).toBe('sales_register');
    expect(await kindOf('Acme 4.xlsx', 'Sheet1')).not.toMatch(/register/);
    expect(await kindOf('Acme 5.xlsx', 'Sales orders')).not.toMatch(/register/);
    const n = await upload('Oct notes.xlsx', await xlsx([['Item', 'Remarks'], ['Pens', 'bought']]));
    await sortDocument(firmId, n, { sorter: other });
    expect((await row(n)).docType).not.toMatch(/register/);
  });
});
