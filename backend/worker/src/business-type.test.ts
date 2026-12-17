/**
 * Client Settings → Business type (real Postgres + RLS, Redis, S3; mock AI readers): GST registration and whether the
 * business gives sales invoices decide how Books treats GST on bills and money received from customers.
 */
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { writeMockPdf } from '@ledgerlens/core/mockpdf';
import { MockInvoiceExtractor } from '@ledgerlens/core/invoice-extractor';
import type { InvoiceRaw } from '@ledgerlens/core/invoice-rows';
import { and, clientDocuments, clients, closeAppDb, deCompanies, deLedgers, deVoucherEntries, deVouchers, eq, transactions, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { keys, putObject } from '@ledgerlens/server';
import { booksSync } from './processors/books-sync';
import { enterDocument } from './processors/document-entries';

let firmId = '', clientId = '', name = '';
beforeAll(async () => { ({ firmId } = await makeFirm()); });
beforeEach(async () => { name = `Small Shop ${randomUUID().slice(0, 6)}`; ({ clientId } = await makeGroup(firmId, { clientName: name })); });
afterAll(() => closeAppDb());

const setType = (gst: string | null, issuesInvoices: boolean | null) => withFirm(firmId, (tx) => tx.update(clients).set({ gstRegistration: gst, issuesInvoices }).where(eq(clients.id, clientId)));
const sync = () => booksSync(firmId, clientId);
async function balance(ledger: string) {
  const [co] = await withFirm(firmId, (tx) => tx.select().from(deCompanies).where(and(eq(deCompanies.clientId, clientId), eq(deCompanies.space, 'auditos'))));
  const rows = await withFirm(firmId, (tx) => tx.select({ type: deVoucherEntries.entryType, paise: deVoucherEntries.amountPaise }).from(deVoucherEntries)
    .innerJoin(deVouchers, eq(deVouchers.id, deVoucherEntries.voucherId)).innerJoin(deLedgers, eq(deLedgers.id, deVoucherEntries.ledgerId))
    .where(and(eq(deVouchers.tallyCompanyId, co!.id), eq(deVouchers.status, 'active'), eq(deLedgers.name, ledger))));
  return rows.reduce((n, r) => n + (r.type === 'dr' ? 1 : -1) * Number(r.paise), 0);
}
const bill = (o: Partial<InvoiceRaw>): InvoiceRaw => ({
  seller_name: 'Ravi Traders', seller_gstin: '33AABCR1234F1Z5', buyer_name: name, buyer_gstin: '', invoice_no: `RT/${randomUUID().slice(0, 4)}`, invoice_date: '10/11/2026',
  hsn: '5205', description: 'Cotton yarn', taxable_value: '10,000.00', cgst: '900.00', sgst: '900.00', igst: '', cess: '', round_off: '', total: '11,800.00', is_credit_or_debit_note: false, ...o,
});
async function upload(docType: string, invoices: InvoiceRaw[]) {
  const id = randomUUID(), body = await writeMockPdf({ invoices }), fileName = `${docType}-${id.slice(0, 4)}.pdf`, fileKey = keys.document(firmId, clientId, id, fileName);
  await putObject(fileKey, body, 'application/pdf');
  await withFirm(firmId, (tx) => tx.insert(clientDocuments).values({ id, firmId, clientId, fileName, mime: 'application/pdf', bytes: body.length, fileKey, sha256: createHash('sha256').update(body).digest('hex'), status: 'sorted', docType, typeSource: 'ai' }));
  await enterDocument(firmId, id, { extractor: new MockInvoiceExtractor() });
  await withFirm(firmId, (tx) => tx.update(transactions).set({ reviewState: 'approved', reviewedBy: 'test' }).where(eq(transactions.documentId, id)));
}
/** Money received in cash from a named person, with no invoice. */
const received = (party: string, paise: number) => withFirm(firmId, (tx) => tx.insert(transactions).values({
  firmId, clientId, shortId: randomUUID().slice(0, 8), amountPaise: paise, direction: 'inflow', partyName: party, narration: `received from ${party}`,
  payMode: 'cash', txnAt: new Date('2026-11-20T06:00:00Z'), reviewState: 'approved', source: 'manual', reviewedBy: 'test',
} as never));

describe('GST registration', () => {
  it('not registered: GST on a purchase bill is part of its cost; set to registered, the same bill claims it', async () => {
    await setType('unregistered', null);
    await upload('purchase_bill', [bill({})]);
    await sync();
    expect(await balance('Purchases')).toBe(1_180_000);
    expect((await balance('Input CGST')) + (await balance('Input SGST'))).toBe(0);
    await setType('regular', null);
    await sync();
    expect(await balance('Purchases')).toBe(1_000_000);
    expect((await balance('Input CGST')) + (await balance('Input SGST'))).toBe(180_000);
  });

  it('composition scheme: same as not registered', async () => {
    await setType('composition', null);
    await upload('purchase_bill', [bill({})]);
    await sync();
    expect(await balance('Purchases')).toBe(1_180_000);
    expect(await balance('Input CGST')).toBe(0);
  });

  it('not set: the bill claims GST as before', async () => {
    await upload('purchase_bill', [bill({})]);
    await sync();
    expect(await balance('Input CGST')).toBe(90_000);
  });
});

describe('sales invoices', () => {
  it('a business with no sales invoices: money from a customer is income; turned back on, it is the customer\'s account', async () => {
    await setType(null, false);
    await received('Kumar', 500_000);
    await sync();
    expect(await balance('Sales')).toBe(-500_000);
    expect(await balance('Kumar')).toBe(0);
    await setType(null, null);
    await sync();
    expect(await balance('Sales')).toBe(0);
  });

  it('what the customer still owed is settled first; only the rest is income', async () => {
    await setType(null, false);
    await upload('sales_invoice', [bill({ seller_name: name, seller_gstin: '', buyer_name: 'Kumar Stores', buyer_gstin: '', description: 'Shirts', taxable_value: '3,000.00', cgst: '', sgst: '', total: '3,000.00' })]);
    await sync();
    expect(await balance('Kumar Stores')).toBe(300_000);
    await received('Kumar Stores', 500_000);
    await sync();
    expect(await balance('Kumar Stores')).toBe(0);
    expect(await balance('Sales')).toBe(-500_000); // the invoice 3,000 + the 2,000 received beyond it
  });
});
