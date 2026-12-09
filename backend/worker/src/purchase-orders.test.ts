/**
 * Purchase orders, from WhatsApp and from Client Documents: identified as an order, filed in the client's Documents
 * with the supporting-document note, never an entry (no Ledger entry → no Books voucher, supplier balance, GST or
 * stock change), never in Review / Recheck; a retry, a restart or the same file again reuses the saved AI read.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MockExtractor, writeMockPng, type ExtractorInput } from '@ledgerlens/core';
import { goodRaw } from '@ledgerlens/core/testutil';
import { writeMockPdf } from '@ledgerlens/core/mockpdf';
import { MockInvoiceExtractor, type InvoiceExtractor } from '@ledgerlens/core/invoice-extractor';
import type { DocSortInput, DocSortResult, DocumentSorter } from '@ledgerlens/core/documents';
import { and, captures, clientDocuments, closeAppDb, eq, transactions, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { keys, putObject, redis } from '@ledgerlens/server';
import { ingestMedia } from './processors/ingest';
import { processExtract } from './processors/extract';
import { sortDocument } from './processors/documents';
import { enterDocument } from './processors/document-entries';

// An order is kept as a supporting document, never an entry (its lines, when read, wait in Books → Purchase → Orders).
const NOTE = expect.stringMatching(/^Purchase order.*: kept as a supporting document — no accounting entry is made from it/);
const MSG_TS = new Date('2026-10-28T05:20:00Z');

let firmId: string;
let g: Awaited<ReturnType<typeof makeGroup>>;
beforeAll(async () => {
  ({ firmId } = await makeFirm());
  g = await makeGroup(firmId, { clientName: 'Digital Vetri' });
});
afterAll(async () => {
  await redis().quit();
  await closeAppDb();
});

/** AI readers that count their (paid) calls. */
class CountingCapture extends MockExtractor {
  calls = 0;
  constructor(name: string) { super({ modelName: name }); }
  override extract(i: ExtractorInput) { this.calls++; return super.extract(i); }
}
class OrderSorter implements DocumentSorter {
  calls = 0;
  async sort(_i: DocSortInput): Promise<DocSortResult> {
    this.calls++;
    return { docType: 'purchase_order', confidence: 0.95, readable: true, unreadableReason: '', period: '2026-10', party: 'Coimbatore Computers & Peripherals', summary: 'Purchase order PO-001 dated 02-10-2026 for 10 laptops', model: 'mock', costMicroUsd: 100 };
  }
}
class CountingInvoices implements InvoiceExtractor {
  calls = 0;
  private inner = new MockInvoiceExtractor();
  extract(i: { file: Buffer; mime: string }) { this.calls++; return this.inner.extract(i); }
}

const entriesOfClient = () => withFirm(firmId, (tx) => tx.select({ id: transactions.id }).from(transactions).where(eq(transactions.clientId, g.clientId)));
const docsOf = (where = eq(clientDocuments.clientId, g.clientId)) => withFirm(firmId, (tx) => tx.select().from(clientDocuments).where(where));
async function newCapture() {
  return withFirm(firmId, async (tx) => (await tx.insert(captures).values({ firmId, clientId: g.clientId, clientGroupId: g.groupId, waMessageId: `MSG${randomUUID().slice(0, 10)}`, senderName: 'Suresh', senderPhone: '+919876543210', messageTs: MSG_TS, rawMessage: { key: { id: 'x' } }, status: 'received' }).returning())[0]!);
}
/** What the worker does with a Documents file: sort, then the entry step (main.ts). */
async function work(documentId: string, sorter: DocumentSorter, invoices: InvoiceExtractor) {
  const s = await sortDocument(firmId, documentId, { sorter });
  if (s.status === 'sorted') await enterDocument(firmId, documentId, { extractor: invoices });
}

describe('a purchase order sent on WhatsApp', () => {
  it('is filed in Documents as an order (no entry), and sending it again reads nothing and files nothing twice', async () => {
    const png = writeMockPng({ ...goodRaw(), is_payment_screenshot: false, document_type: 'order', bill: null } as never, { seed: 41 });
    const ex = { primary: new CountingCapture('claude-haiku-5-5'), fallback: new CountingCapture('claude-sonnet-5-5') };
    const sorter = new OrderSorter();
    const invoices = new CountingInvoices();

    const c1 = await newCapture();
    await ingestMedia(firmId, c1.id, { download: async () => ({ base64: png.toString('base64'), mimetype: 'image/png' }) });
    expect(await processExtract(firmId, c1.id, ex)).toEqual({ status: 'not_payment' });
    const [doc] = await docsOf(eq(clientDocuments.captureId, c1.id));
    expect(doc).toBeDefined();
    await work(doc!.id, sorter, invoices);

    const [filed] = await docsOf(eq(clientDocuments.id, doc!.id));
    expect(filed).toMatchObject({ status: 'sorted', docType: 'purchase_order', party: 'Coimbatore Computers & Peripherals' });
    expect(filed!.summary).toContain('PO-001');
    expect(filed!.result).toEqual({ note: NOTE, filed: 'reference' });

    // The same PO sent again (another message), and a worker retry of the first: no AI read, no second copy.
    const c2 = await newCapture();
    await ingestMedia(firmId, c2.id, { download: async () => ({ base64: png.toString('base64'), mimetype: 'image/png' }) });
    await processExtract(firmId, c2.id, ex);
    await withFirm(firmId, (tx) => tx.update(captures).set({ status: 'queued' }).where(eq(captures.id, c1.id)));
    await processExtract(firmId, c1.id, ex);
    expect(ex.primary.calls + ex.fallback.calls).toBe(1);
    expect((await docsOf()).filter((d) => d.sha256 === filed!.sha256)).toHaveLength(1);
    expect(sorter.calls).toBe(1);

    // Zero accounting impact: no Ledger entry at all (so nothing for Books, the supplier, GST or stock).
    expect(invoices.calls).toBe(0);
    expect(await entriesOfClient()).toHaveLength(0);
  });
});

describe('a purchase order uploaded in Client Documents', () => {
  it('is filed with the note, never entered, and a retry or a second upload reads nothing again', async () => {
    const sorter = new OrderSorter();
    const invoices = new CountingInvoices();
    const body = await writeMockPdf({ invoices: [] });
    const upload = async (fileName: string) => {
      const id = randomUUID();
      const key = keys.document(firmId, g.clientId, id, fileName);
      await putObject(key, body, 'application/pdf');
      const { createHash } = await import('node:crypto');
      await withFirm(firmId, (tx) => tx.insert(clientDocuments).values({ id, firmId, clientId: g.clientId, fileName, mime: 'application/pdf', bytes: body.length, fileKey: key, sha256: createHash('sha256').update(body).digest('hex'), status: 'uploaded' }));
      return id;
    };

    const a = await upload('PO-001 Coimbatore.pdf');
    await work(a, sorter, invoices);
    const [d] = await docsOf(eq(clientDocuments.id, a));
    expect(d).toMatchObject({ status: 'sorted', docType: 'purchase_order', reason: null });
    expect(d!.result).toEqual({ note: NOTE, filed: 'reference' });

    // A worker retry / restart re-runs the job, and the entry step again: same outcome, no AI read.
    await work(a, sorter, invoices);
    await enterDocument(firmId, a, { extractor: invoices });
    // The same file uploaded again under another name: its saved read is reused.
    const b = await upload('scan copy.pdf');
    await work(b, sorter, invoices);
    const [d2] = await docsOf(eq(clientDocuments.id, b));
    expect(d2).toMatchObject({ status: 'sorted', docType: 'purchase_order' });
    expect(d2!.result).toEqual({ note: NOTE, filed: 'reference' });

    expect(sorter.calls).toBe(1);
    expect(invoices.calls).toBe(0);
    expect(await withFirm(firmId, (tx) => tx.select({ id: transactions.id }).from(transactions).where(and(eq(transactions.clientId, g.clientId))))).toHaveLength(0);
  });
});
