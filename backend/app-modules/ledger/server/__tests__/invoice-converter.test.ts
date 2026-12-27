import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { writePngWithText } from '@ledgerlens/core/mockpng';
import { invoiceDate, markWrongSide, type InvoiceRaw } from '@ledgerlens/core/invoice-rows';
import { invoicesXlsx, readInvoices } from '../invoice-converter';
import { deriveBatch, type LedgerSnapshot } from '../../../data-entry/server/engine/deriveVouchers';
import type { MappableField } from '../../../data-entry/server/services/BookkeepingImportService';

const inv = (o: Partial<InvoiceRaw> = {}): InvoiceRaw => ({
  seller_name: 'Lens Traders', seller_gstin: '33AAAAA0000A1Z5', buyer_name: 'Kumar Yarns', buyer_gstin: '33BBBBB1111B1Z5',
  invoice_no: 'INV-101', invoice_date: '04-Dec-2026', hsn: '5205', description: 'Cotton yarn', taxable_value: '10,000.00',
  cgst: '900.00', sgst: '900.00', igst: '', cess: '', round_off: '', total: '11,800.00', is_credit_or_debit_note: false, ...o,
});
const png = (invoices: InvoiceRaw[]) => writePngWithText(JSON.stringify({ invoices }));

const ledgers: LedgerSnapshot = {
  salesLedgers: [], purchaseLedgers: [], bankLedgers: [], cashLedgers: [], cessOutputLedgerId: null, cessInputLedgerId: null, tdsLedgerId: null, tcsLedgerId: null, discountLedgerId: null, roundOffLedgerId: null, freightLedgerId: null,
  parties: [], salesLedgerId: 'L-S', purchaseLedgerId: 'L-P',
  cgstOutputLedgerId: 'L-CO', sgstOutputLedgerId: 'L-SO', igstOutputLedgerId: 'L-IO',
  cgstInputLedgerId: 'L-CI', sgstInputLedgerId: 'L-SI', igstInputLedgerId: 'L-II',
};

/** The mapping a person picks on Import for our file: each header is the field of the same name. */
const mapping = (side: 'sales' | 'purchase'): Record<string, MappableField> => ({
  A: 'date', B: side === 'sales' ? 'invoice_no' : 'bill_no', C: side === 'sales' ? 'customer' : 'supplier', D: 'gstin', E: 'hsn',
  F: 'description', G: 'taxable_value', H: 'cgst', I: 'sgst', J: 'igst', K: 'cess', L: 'total',
});

async function sheetRows(buf: Buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as unknown as ArrayBuffer);
  const ws = wb.worksheets[0]!;
  const out: string[][] = [];
  for (let r = 1; r <= ws.rowCount; r++) {
    const vals: string[] = [];
    for (let c = 1; c <= 12; c++) vals.push(String(ws.getRow(r).getCell(c).text ?? '').trim());
    out.push(vals);
  }
  return out;
}

describe('invoice converter → Books Import', () => {
  process.env.EXTRACTOR = 'mock';

  it('sales: the buyer is the party, and the file imports as a balanced Sales voucher', async () => {
    const { rows } = await readInvoices(png([inv()]), 'a.png', 'sales', null);
    expect(rows[0]).toMatchObject({ party: 'Kumar Yarns', gstin: '33BBBBB1111B1Z5', date: '04/12/2026', taxablePaise: 1_000_000, totalPaise: 1_180_000, flags: [] });
    const [header, ...data] = await sheetRows(await invoicesXlsx(rows, 'sales'));
    expect(header).toEqual(['Date', 'Invoice no', 'Customer', 'GSTIN', 'HSN', 'Description', 'Taxable value', 'CGST', 'SGST', 'IGST', 'Cess', 'Total']);
    const b = deriveBatch(data, { target: 'sales_register', columnMap: mapping('sales'), headerRow: 1, dateFormat: 'DD/MM/YYYY', currencyAliases: {}, ledgers });
    expect(b.flags).toEqual([]);
    expect(b.vouchers).toHaveLength(1);
    expect(b.vouchers[0]).toMatchObject({ balanced: true, totalPaise: 1_180_000 });
  });

  it('purchase: the seller is the party; IGST bill balances', async () => {
    const { rows } = await readInvoices(png([inv({ cgst: '', sgst: '', igst: '1,800.00' })]), 'b.png', 'purchase', null);
    expect(rows[0]).toMatchObject({ party: 'Lens Traders', igstPaise: 180_000, flags: [] });
    const [, ...data] = await sheetRows(await invoicesXlsx(rows, 'purchase'));
    const b = deriveBatch(data, { target: 'purchase_register', columnMap: mapping('purchase'), headerRow: 1, dateFormat: 'DD/MM/YYYY', currencyAliases: {}, ledgers });
    expect(b.flags).toEqual([]);
    expect(b.vouchers[0]).toMatchObject({ balanced: true });
  });

  it('flags what would not import cleanly', async () => {
    const { rows } = await readInvoices(png([
      inv({ total: '11,800.40', round_off: '0.40' }),
      inv({ invoice_no: '', buyer_name: '', invoice_date: 'sometime' }),
      inv({ is_credit_or_debit_note: true }),
    ]), 'c.pdf.png', 'sales', null);
    expect(rows[0]).toMatchObject({ flags: [], taxablePaise: 1_000_040, totalPaise: 1_180_040 });
    expect(rows[1]!.flags).toEqual(expect.arrayContaining(['Date missing or unreadable', 'Invoice no missing', 'Customer name missing']));
    expect(rows[2]!.flags[0]).toMatch(/Credit\/debit note/);
  });

  it('reads Indian date layouts day-first', () => {
    expect(['04/12/2026', '4-12-26', '2026-12-04', '04 Dec 2026', '4th December, 2026'].map(invoiceDate)).toEqual(Array(5).fill('04/12/2026'));
    expect(invoiceDate('31/02/2026')).toBeNull();
  });

  it('flags a purchase bill dropped into the Sales folder', async () => {
    const supplierBill = inv({ seller_name: 'Raj Packaging', seller_gstin: '07AAGFR6604N1ZB', buyer_name: 'Lens Traders', buyer_gstin: '33AAAAA0000A1Z5' });
    const { rows } = await readInvoices(png([inv(), inv({ invoice_no: 'INV-102' }), inv({ invoice_no: 'INV-103' }), supplierBill]), 'f.png', 'sales', null);
    const marked = markWrongSide(rows, 'sales');
    expect(marked.slice(0, 3).every((r) => r.flags.length === 0)).toBe(true);
    expect(marked[3]!.flags[0]).toMatch(/Wrong page\? Seller is Raj Packaging.*Purchase bills/);
    expect(markWrongSide(rows.slice(0, 2).concat(rows[3]!), 'sales').every((r) => !r.flags.some((f) => f.startsWith('Wrong page')))).toBe(false);
  });
});
