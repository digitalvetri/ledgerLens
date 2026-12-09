/**
 * Every tool on the Tools page, run once end to end through the API (upload → job → output document → download).
 * The per-service tests next to this file check the conversions in depth; this one proves each card works in
 * LedgerLens. Tools that need LibreOffice / Ghostscript / qpdf / poppler are skipped where the binary is missing;
 * OCR needs tesseract.js to fetch its English data once (TOOLS_TEST_OCR=0 skips it offline).
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { runTool, startFirm, type Firm } from './harness';
import { positionedPdf } from './compliance-helpers';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
const has = (bin: string) => { try { execFileSync('which', [bin], { stdio: 'ignore' }); return true; } catch { return false; } };
const office = has('soffice');

async function textPdf(lines: string[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  lines.forEach((t, i) => page.drawText(t, { x: 72, y: 760 - i * 20, size: 12, font }));
  return Buffer.from(await doc.save());
}

async function xlsx(rows: unknown[][], sheet = 'Sheet1'): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(sheet);
  rows.forEach((r) => ws.addRow(r));
  return Buffer.from(await wb.xlsx.writeBuffer());
}

let f: Firm;
beforeAll(async () => { f = await startFirm(); });

async function expectDone(toolId: string, files: { name: string; bytes: Buffer; type?: string }[], options: Record<string, unknown> = {}) {
  const { job } = await runTool(f, toolId, files, options);
  expect(job.body.data.status, `${toolId}: ${JSON.stringify(job.body.data)}`).toBe('completed');
  const out = job.body.data.output;
  const dl = await f.api(`/api/tool-documents/${out.id}/download`);
  expect(dl.status).toBe(200);
  expect(dl.bytes.length).toBe(out.file_size);
  return { out, bytes: dl.bytes, meta: job.body.data.meta };
}

describe('every tool, end to end', () => {
  it('PDF to Excel', async () => {
    const pdf = await positionedPdf([
      [[50, 'Date'], [150, 'Particulars'], [350, 'Amount', 80]],
      [[50, '01/04/2026'], [150, 'Opening stock'], [350, '1,200.00', 80]],
      [[50, '02/04/2026'], [150, 'Sales'], [350, '3,400.00', 80]],
      [[50, '03/04/2026'], [150, 'Purchases'], [350, '560.00', 80]],
    ]);
    const { out } = await expectDone('pdf-to-excel', [{ name: 'table.pdf', bytes: pdf }]);
    expect(out.filename).toBe('table.xlsx');
  });

  it.skipIf(!office)('Excel to PDF', async () => {
    const { bytes } = await expectDone('excel-to-pdf', [{ name: 'invoice.xlsx', bytes: fixture('invoice.xlsx') }], { fit_to_width: true });
    expect(bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
  }, 180_000);

  it('PDF to Word', async () => {
    const { out } = await expectDone('pdf-to-word', [{ name: 'letter.pdf', bytes: await textPdf(['Dear Sir,', 'Please find the statement attached.', 'Regards']) }]);
    expect(out.file_type).toBe('word');
  });

  it.skipIf(!office)('Word to Excel', async () => {
    const { out } = await expectDone('word-to-excel', [{ name: 'letter.docx', bytes: fixture('letter.docx') }]);
    expect(out.file_type).toBe('excel');
  }, 180_000);

  it('Excel to Word', async () => {
    const { out } = await expectDone('excel-to-word', [{ name: 'invoice.xlsx', bytes: fixture('invoice.xlsx') }]);
    expect(out.file_type).toBe('word');
  });

  it.skipIf(!has('gs'))('Compress PDF', async () => {
    await expectDone('compress-pdf', [{ name: 'c.pdf', bytes: await textPdf(['compress']) }], { level: 'high' });
  });

  it.skipIf(!has('qpdf') && !has('gs'))('Unlock PDF (known password)', async () => {
    const { bytes } = await expectDone('unlock-pdf', [{ name: 'locked.pdf', bytes: fixture('locked-aes128.pdf') }], { password: 'ABCDE1234F', authorised: true });
    expect((await PDFDocument.load(bytes)).isEncrypted).toBe(false);
  });

  it('e-Sign PDF (visible mark)', async () => {
    const { meta } = await expectDone('esign-pdf', [{ name: 's.pdf', bytes: await textPdf(['Approve']) }], { signer_name: 'Ravi Kumar', designation: 'Partner', placement: 'bottom-right', page: 1, date: '09 Dec 2026' });
    expect(meta.signature).toBeTruthy();
  });

  it('PDF Editor (edit list applied on the server)', async () => {
    const { bytes } = await expectDone('pdf-editor', [{ name: 'e.pdf', bytes: await textPdf(['Original']) }], {
      edits: { pages: [{ source: 0 }, { source: null }], objects: [{ type: 'text', page: 0, x: 72, y: 700, lines: ['Fee ₹ 1,500 received'], size: 12, font: 'sans' }] },
    });
    expect((await PDFDocument.load(bytes)).getPageCount()).toBe(2);
  });

  it.skipIf(process.env.TOOLS_TEST_OCR === '0' || !has('pdftoppm'))('OCR Scan (image → searchable PDF + text)', async () => {
    const { out, meta } = await expectDone('ocr-scan', [{ name: 'scan.png', bytes: fixture('scan.png'), type: 'image/png' }], { outputs: ['pdf', 'txt'] });
    expect(out.file_type).toBe('pdf');
    expect(typeof meta.average_confidence).toBe('number');
  }, 180_000);

  it('GST JSON ⇄ Excel (both directions)', async () => {
    const { out, bytes } = await expectDone('gst-json-excel', [{ name: 'gstr1.json', bytes: fixture('compliance/gstr1.json'), type: 'application/json' }]);
    expect(out.file_type).toBe('excel');
    const back = await expectDone('gst-json-excel', [{ name: 'gstr1-edit.xlsx', bytes }]);
    expect(back.out.filename).toBe('gstr1-edit.json');
  });

  it('Bank Statement to Excel', async () => {
    const { meta } = await expectDone('bank-statement-to-excel', [{ name: 'hdfc.pdf', bytes: fixture('compliance/hdfc-statement.pdf') }]);
    expect(meta.transactions).toBeGreaterThan(0);
  });

  it('Form 26AS to Excel', async () => {
    const { meta } = await expectDone('form-26as-to-excel', [{ name: 'form26as.txt', bytes: fixture('compliance/form26as.txt'), type: 'text/plain' }]);
    expect(meta.rows).toBe(3);
  });

  it('TDS Text / FVU generator (Form 140)', async () => {
    const sheet = await xlsx([
      ['Deductee PAN', 'Deductee Name', 'Section', 'Payment Date', 'Amount Paid', 'TDS Rate', 'TDS Amount', 'BSR Code', 'Challan No', 'Challan Date'],
      ['AAAPA1111A', 'Sample Consultant', '194J', '10/04/2026', 50000, 10, 5000, '0510308', '12345', '07/05/2026'],
      ['BBBPB2222B', 'Demo Contractor', '194C', '22/05/2026', 80000, 1, 800, '0510308', '23456', '07/06/2026'],
    ], 'Deductees');
    const { bytes } = await expectDone('tds-fvu-generator', [{ name: 'tds.xlsx', bytes: sheet }], {
      quarter: 'Q1', financial_year: '2026-27', tan: 'CHEA12345B', deductor_pan: 'AABCK1234M', deductor_name: 'Kaveri Traders Pvt Ltd', deductor_type: 'K',
      address1: 'No 12, 2nd Floor', address3: 'Anna Salai', address5: 'Chennai', state: 'Tamil Nadu', pincode: '600018', email: 'accounts@kaveri.example', phone: '98765 43210',
      rp_name: 'Ravi Kumar', rp_designation: 'Director', rp_pan: 'ABCPK1234L', rp_same_address: true,
    });
    expect(bytes.toString('ascii')).toContain('^FH^');
  });

  it('Invoice to e-Invoice JSON', async () => {
    const seller = ['33AABCK1234M1Z5', 'Kaveri Traders Pvt Ltd', '12 Anna Salai', 'Chennai', '600002'];
    const buyer = ['33AAACS1234A1Z5', 'Sharma Traders', '5 Mint St', 'Chennai', '600001', '33'];
    const sheet = await xlsx([
      ['Invoice No', 'Invoice Date', 'Seller GSTIN', 'Seller Name', 'Seller Address', 'Seller City', 'Seller Pincode', 'Buyer GSTIN', 'Buyer Name', 'Buyer Address',
        'Buyer City', 'Buyer Pincode', 'Place of Supply', 'Item Description', 'HSN', 'Quantity', 'Unit', 'Unit Price', 'Taxable Value', 'GST Rate', 'IGST', 'CGST', 'SGST'],
      ['KT/26-27/001', '01/04/2026', ...seller, ...buyer, 'Cotton fabric', '5208', 1000, 'MTR', 125, 125000, 18, '', 11250, 11250],
    ]);
    const { bytes } = await expectDone('invoice-to-einvoice-json', [{ name: 'invoices.xlsx', bytes: sheet }]);
    expect(JSON.parse(bytes.toString('utf8'))).toHaveLength(1);
  });

  it('Invoice to e-Invoice JSON refuses rows the IRP would reject, naming every row', async () => {
    const { job } = await runTool(f, 'invoice-to-einvoice-json', [{ name: 'einvoice.xlsx', bytes: fixture('compliance/einvoice.xlsx') }]);
    expect(job.body.data.status).toBe('failed');
    expect(job.body.data.meta.problems.length).toBeGreaterThan(0);
  });
});
