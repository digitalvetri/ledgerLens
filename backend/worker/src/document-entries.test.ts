/**
 * Client Documents → Ledger: each invoice on a sorted document becomes one entry (sale / purchase / note by the
 * client's side), the same invoice is never entered twice, problems wait in Review, and a re-read replaces.
 */
import { randomUUID } from 'node:crypto';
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

  it('a sales register (CSV): rows already in the Ledger are only checked, the rest are entered from it — once', async () => {
    // RG/1 came as its own invoice; RG/2 did not; RG/1 is in the Ledger at ₹11,800 and the register agrees.
    const first = await doc('sales_invoice', [inv({ invoice_no: 'RG/1', buyer_name: 'Velan Mills', buyer_gstin: '33AABCV1111A1Z5' })]);
    await enterDocument(firmId, first, { extractor });
    const id = randomUUID();
    const fileName = `sales-register-${id.slice(0, 4)}.csv`;
    const body = Buffer.from(['Sales Register Nov 2026', 'Date,Invoice No,Customer,GSTIN,Taxable Value,CGST,SGST,IGST,Invoice Total',
      '05/11/2026,RG/1,Velan Mills,33AABCV1111A1Z5,"10,000.00",900,900,,"11,800.00"',
      '06/11/2026,RG/2,Kaveri Traders,29AABCK2222B1Z6,5000,,,900,5900', 'Total,,,,15000,900,900,900,17700'].join('\n'));
    const key = keys.document(firmId, clientId, id, fileName);
    await putObject(key, body, 'text/csv');
    await withFirm(firmId, (tx) => tx.insert(clientDocuments).values({ id, firmId, clientId, fileName, mime: 'text/csv', bytes: body.length, fileKey: key, status: 'sorted', docType: 'sales_register', typeSource: 'ai' }));
    expect(await enterDocument(firmId, id, { extractor })).toMatchObject({ state: 'entered' });
    const made = await entriesOf(id);
    expect(made.map((e) => [e.billNo, e.billKind, e.amountPaise])).toEqual([['RG/2', 'sale', 5_900_00]]);
    const [d] = await withFirm(firmId, (tx) => tx.select().from(clientDocuments).where(eq(clientDocuments.id, id)));
    expect(d!.result).toMatchObject({ entries: 1, recon: { rows: 2, matched: 1, missing: [] } });
    // Run again (a retry): RG/2 is replaced, not doubled; RG/1 is still not entered from the register.
    await enterDocument(firmId, id, { extractor });
    expect((await entriesOf(id)).filter((e) => e.reviewState !== 'rejected')).toHaveLength(1);
    // The same register uploaded again as another document: everything is already in the Ledger — nothing entered.
    const again = randomUUID();
    await withFirm(firmId, (tx) => tx.insert(clientDocuments).values({ id: again, firmId, clientId, fileName: `again-${fileName}`, mime: 'text/csv', bytes: body.length, fileKey: key, status: 'sorted', docType: 'sales_register', typeSource: 'ai' }));
    await enterDocument(firmId, again, { extractor });
    expect(await entriesOf(again)).toHaveLength(0);
    const [d2] = await withFirm(firmId, (tx) => tx.select().from(clientDocuments).where(eq(clientDocuments.id, again)));
    expect(d2!.result).toMatchObject({ filed: 'reconciled', recon: { rows: 2, matched: 2 } });
  });
});

