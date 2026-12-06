import ExcelJS from 'exceljs';
import { createInvoiceExtractor, normalizeInvoice, type InvoiceRow, type InvoiceSide } from '@ledgerlens/core/invoice-extractor';

/**
 * Book converter → Sales / Purchase: invoice photos, scans or PDFs → Sales.xlsx / Purchase.xlsx in the columns
 * Books → Import (Sales register / Purchase register) reads. Writes nothing to the books.
 */
export class InvoiceConvertError extends Error {}

export function mimeOf(buf: Buffer): string {
  if (buf.subarray(0, 4).toString('latin1') === '%PDF') return 'application/pdf';
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg';
  if (buf[0] === 0x89 && buf[1] === 0x50) return 'image/png';
  if (buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  throw new InvoiceConvertError('Only photos (JPG, PNG, WEBP) and PDFs can be read.');
}

export async function readInvoices(buf: Buffer, fileName: string, side: InvoiceSide, apiKey: string | null) {
  const mode = (process.env.EXTRACTOR as 'anthropic' | 'mock') ?? 'mock';
  if (mode !== 'mock' && !apiKey) throw new InvoiceConvertError("Reading bills needs the AI reader. Add your firm's Anthropic key in Settings → API keys.");
  const ex = createInvoiceExtractor({
    EXTRACTOR: mode,
    ANTHROPIC_API_KEY: apiKey ?? undefined,
    model: process.env.ANTHROPIC_MODEL_STATEMENT || process.env.ANTHROPIC_MODEL_FALLBACK || 'claude-sonnet-5-5',
  });
  const res = await ex.extract({ file: buf, mime: mimeOf(buf) });
  return { rows: res.invoices.map((i) => normalizeInvoice(i, side, fileName)), model: res.model, costMicroUsd: res.costMicroUsd };
}

/** Header text matches the Import page's field names, so mapping the columns there is a straight pick. */
export async function invoicesXlsx(rows: InvoiceRow[], side: InvoiceSide): Promise<Buffer> {
  const sales = side === 'sales';
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(sales ? 'Sales' : 'Purchase');
  ws.columns = [
    { header: 'Date', key: 'date', width: 12 },
    { header: sales ? 'Invoice no' : 'Bill no', key: 'number', width: 16 },
    { header: sales ? 'Customer' : 'Supplier', key: 'party', width: 32 },
    { header: 'GSTIN', key: 'gstin', width: 18 },
    { header: 'HSN', key: 'hsn', width: 12 },
    { header: 'Description', key: 'description', width: 28 },
    { header: 'Taxable value', key: 'taxable', width: 14 },
    { header: 'CGST', key: 'cgst', width: 11 },
    { header: 'SGST', key: 'sgst', width: 11 },
    { header: 'IGST', key: 'igst', width: 11 },
    { header: 'Cess', key: 'cess', width: 10 },
    { header: 'Total', key: 'total', width: 14 },
  ];
  const rs = (p: number | null) => (p == null ? null : p / 100);
  for (const r of rows)
    ws.addRow({
      date: r.date, number: r.number, party: r.party, gstin: r.gstin, hsn: r.hsn, description: r.description,
      taxable: rs(r.taxablePaise), cgst: rs(r.cgstPaise), sgst: rs(r.sgstPaise), igst: rs(r.igstPaise), cess: rs(r.cessPaise), total: rs(r.totalPaise),
    });
  ws.getRow(1).font = { bold: true };
  for (const k of ['taxable', 'cgst', 'sgst', 'igst', 'cess', 'total']) ws.getColumn(k).numFmt = '0.00';
  ws.getColumn('date').numFmt = '@';
  return Buffer.from(await wb.xlsx.writeBuffer());
}
