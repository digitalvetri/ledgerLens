/**
 * One file, one paid AI read: a retry / restart / re-run of the entry step, the same file under another name, and two
 * jobs at once all reuse the saved read; a failed read saves nothing; entries are never made twice.
 */
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { writeMockPdf } from '@ledgerlens/core/mockpdf';
import { MockInvoiceExtractor } from '@ledgerlens/core/invoice-extractor';
import { MockDocumentSorter } from '@ledgerlens/core/documents';
import type { InvoiceExtractor } from '@ledgerlens/core/invoice-extractor';
import type { InvoiceRaw } from '@ledgerlens/core/invoice-rows';
import { and, clientDocuments, clients, closeAppDb, documentReads, eq, notInArray, transactions, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { keys, putObject, redis } from '@ledgerlens/server';
import { enterDocument } from './processors/document-entries';
import { sortDocument, sortedNotEntered } from './processors/documents';
import { readOnce, withLock } from './processors/read-once';

let firmId: string;
let clientId: string;
const GSTIN = '33AAACL1234F1Z5';

beforeAll(async () => {
  ({ firmId } = await makeFirm());
  ({ clientId } = await makeGroup(firmId, { clientName: 'Lens Enterprises' }));
  await withFirm(firmId, (tx) => tx.update(clients).set({ gstin: GSTIN }).where(eq(clients.id, clientId)));
});
afterAll(async () => {
  await redis().quit();
  await closeAppDb();
});

/** An AI reader that counts its (paid) calls; it can be told to fail. */
class CountingExtractor implements InvoiceExtractor {
  calls = 0;
  fail = false;
  private inner = new MockInvoiceExtractor();
  async extract(input: { file: Buffer; mime: string }) {
    this.calls++;
    if (this.fail) throw new Error('503 overloaded');
    await new Promise((r) => setTimeout(r, 50));
    return { ...(await this.inner.extract(input)), costMicroUsd: 1000 };
  }
}

const inv = (o: Partial<InvoiceRaw>): InvoiceRaw => ({
  seller_name: 'Lens Enterprises', seller_gstin: GSTIN, buyer_name: 'Kumar Yarns', buyer_gstin: '33AAKFK5678G1Z2', invoice_no: 'RO/1',
  invoice_date: '04/11/2026', hsn: '', description: 'Cotton yarn', taxable_value: '10,000.00', cgst: '900.00', sgst: '900.00', igst: '',
  cess: '', round_off: '', total: '11,800.00', is_credit_or_debit_note: false, ...o,
});
async function doc(body: Buffer, o: { name?: string; status?: string; docType?: string | null } = {}) {
  const id = randomUUID();
  const fileName = o.name ?? `sales-${id.slice(0, 4)}.pdf`;
  const key = keys.document(firmId, clientId, id, fileName);
  await putObject(key, body, 'application/pdf');
  const sha256 = createHash('sha256').update(body).digest('hex');
  await withFirm(firmId, (tx) => tx.insert(clientDocuments).values({ id, firmId, clientId, fileName, mime: 'application/pdf', bytes: body.length, fileKey: key, sha256, status: o.status ?? 'sorted', docType: o.docType === undefined ? 'sales_invoice' : o.docType, typeSource: 'ai' }));
  return id;
}
const live = (documentId: string) => withFirm(firmId, (tx) => tx.select().from(transactions)
  .where(and(eq(transactions.documentId, documentId), notInArray(transactions.reviewState, ['rejected', 'duplicate']))));

describe('one file, one paid AI read', () => {
  it('a retry of the entry step (after a worker restart or a failed posting) reuses the saved read and makes no second entry', async () => {
    const ex = new CountingExtractor();
    const id = await doc(await writeMockPdf({ invoices: [inv({ invoice_no: 'RO/1' })] }));
    expect(await enterDocument(firmId, id, { extractor: ex })).toMatchObject({ state: 'entered', entries: 1 });
    // The job ran again: worker restart, BullMQ retry, "Try again", a re-match after a bank statement.
    await withFirm(firmId, (tx) => tx.update(clientDocuments).set({ result: null }).where(eq(clientDocuments.id, id)));
    expect(await sortedNotEntered(firmId, id)).toBe(true);
    expect(await enterDocument(firmId, id, { extractor: ex })).toMatchObject({ state: 'entered', entries: 1 });
    await enterDocument(firmId, id, { extractor: ex });
    expect(ex.calls).toBe(1);
    expect(await live(id)).toHaveLength(1);
    const reads = await withFirm(firmId, (tx) => tx.select().from(documentReads).where(eq(documentReads.clientId, clientId)));
    expect(reads.filter((r) => r.kind === 'invoices')).toHaveLength(1);
  });

  it('the same file uploaded again under another name is not read again, and its invoice is not entered twice', async () => {
    const ex = new CountingExtractor();
    const body = await writeMockPdf({ invoices: [inv({ invoice_no: 'RO/2' })] });
    const a = await doc(body, { name: 'bill-from-whatsapp.pdf' });
    const b = await doc(body, { name: 'renamed copy.pdf' });
    await enterDocument(firmId, a, { extractor: ex });
    const r = await enterDocument(firmId, b, { extractor: ex });
    expect(ex.calls).toBe(1);
    expect(r).toMatchObject({ duplicates: 1 });
    expect(await live(a)).toHaveLength(1);
    expect(await live(b)).toHaveLength(0);
  });

  it('a failed read saves nothing; the next try reads, and then it is saved', async () => {
    const ex = new CountingExtractor();
    const id = await doc(await writeMockPdf({ invoices: [inv({ invoice_no: 'RO/3' })] }));
    ex.fail = true;
    await expect(enterDocument(firmId, id, { extractor: ex })).rejects.toThrow(/503/);
    ex.fail = false;
    await enterDocument(firmId, id, { extractor: ex });
    await enterDocument(firmId, id, { extractor: ex });
    expect(ex.calls).toBe(2);
    expect(await live(id)).toHaveLength(1);
  });

  it('two jobs for one file at the same time pay for one read and make its entry once', async () => {
    const ex = new CountingExtractor();
    const id = await doc(await writeMockPdf({ invoices: [inv({ invoice_no: 'RO/4' })] }));
    const job = () => withLock(`enter:${id}`, 60_000, () => enterDocument(firmId, id, { extractor: ex }));
    await Promise.all([job(), job()]);
    expect(ex.calls).toBe(1);
    expect(await live(id)).toHaveLength(1);
  });

  it('concurrent reads of one file wait for each other: one call', async () => {
    let calls = 0;
    const k = { firmId, clientId, sha256: randomUUID(), kind: 'facts:gst' };
    const read = async () => { calls++; await new Promise((r) => setTimeout(r, 100)); return { kind: 'gst', costMicroUsd: 500, model: 'm' }; };
    const [x, y, z] = await Promise.all([readOnce(k, read), readOnce(k, read), readOnce(k, read)]);
    expect(calls).toBe(1);
    expect([x, y, z].filter((r) => r.reused)).toHaveLength(2);
    expect([x, y, z].every((r) => r.kind === 'gst')).toBe(true);
    // A reused read is free: usage is not counted twice.
    expect([x, y, z].map((r) => r.costMicroUsd).sort()).toEqual([0, 0, 500]);
  });

  it('a file already sorted by the AI is not sorted (paid) again when it comes back under another name', async () => {
    let calls = 0;
    const inner = new MockDocumentSorter();
    const sorter = { sort: (i: Parameters<MockDocumentSorter['sort']>[0]) => { calls++; return inner.sort(i); } };
    const body = await writeMockPdf({ invoices: [inv({ invoice_no: 'RO/5' })] });
    const a = await doc(body, { name: 'sales invoice RO5.pdf', status: 'uploaded', docType: null });
    const b = await doc(body, { name: 'sales invoice copy.pdf', status: 'uploaded', docType: null });
    await sortDocument(firmId, a, { sorter });
    await sortDocument(firmId, b, { sorter });
    expect(calls).toBe(1);
    const [da, db] = await Promise.all([a, b].map(async (id) => (await withFirm(firmId, (tx) => tx.select().from(clientDocuments).where(eq(clientDocuments.id, id))))[0]!));
    expect(db!.docType).toBe(da!.docType);
    // A sorted document is not sorted again on a retry either.
    expect(await sortDocument(firmId, a, { sorter })).toEqual({ status: 'skipped' });
    expect(calls).toBe(1);
  });
});
