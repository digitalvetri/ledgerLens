/**
 * Caption first (real Postgres + RLS, Redis, S3; mock AI readers): a WhatsApp caption is read and stored BEFORE its
 * attachment, goes into every read of the file and decides the accounting purpose; the attachment gives the figures.
 * Where the two disagree the entry is held for clarification (not Review, not Recheck) and nothing reaches Books.
 * Read-once and idempotency hold: a retry reuses the read, a resend makes no second voucher, and two genuine payments
 * with the same amount and person stay two.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import JSZip from 'jszip';
import { MockExtractor, writeMockPng, type ExtractorInput } from '@ledgerlens/core';
import { goodRaw } from '@ledgerlens/core/testutil';
import { writeMockPdf } from '@ledgerlens/core/mockpdf';
import { MockInvoiceExtractor } from '@ledgerlens/core/invoice-extractor';
import type { InvoiceRaw } from '@ledgerlens/core/invoice-rows';
import type { DocSortInput, DocumentSorter } from '@ledgerlens/core/documents';
import { holdKind } from '@ledgerlens/core/validate';
import { and, captures, closeAppDb, deCapturePostings, deLedgers, deVoucherEntries, deVouchers, eq, inArray, transactions, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { ingestMedia } from './processors/ingest';
import { processExtract } from './processors/extract';
import { parseTextCapture } from './processors/parse-text';
import { sortDocument } from './processors/documents';
import { enterDocument } from './processors/document-entries';
import { booksSync } from './processors/books-sync';
import { readCounts } from './processors/read-once';

const MSG_TS = new Date('2026-11-12T06:30:00Z');
const CLIENT = 'Digital Vetri Pvt Ltd';

/** The order things happen in, across the pipeline. */
const events: string[] = [];

/** A mock payment reader that records what it was given and whether the caption was already read and stored. */
class SpyExtractor extends MockExtractor {
  seen: { caption: string | null; storedFirst: boolean }[] = [];
  override async extract(input: ExtractorInput) {
    const caption = input.context?.caption ?? null;
    const stored = caption
      ? await withFirm(firmId, (tx) => tx.select({ i: captures.captionIntent }).from(captures).where(and(eq(captures.firmId, firmId), eq(captures.caption, caption))))
      : [];
    this.seen.push({ caption, storedFirst: stored.length > 0 && stored.every((r) => r.i != null) });
    events.push(`read file (caption ${caption ? 'given' : 'none'})`);
    return super.extract(input);
  }
}
const primary = new SpyExtractor({ modelName: 'claude-haiku-5-5' });
const fallback = new SpyExtractor({ modelName: 'claude-sonnet-5-5' });
const deps = { primary, fallback };

let firmId = '';
let g: Awaited<ReturnType<typeof makeGroup>>;

beforeAll(async () => {
  ({ firmId } = await makeFirm());
  g = await makeGroup(firmId, { clientName: CLIENT });
  await makeGroup(firmId, { clientName: 'Kumar Traders' }); // another client of the same firm
});
afterAll(() => closeAppDb());

let seed = 100;
/** A UPI screenshot: the client paid `amount` to Ravi Kumar (UTR given). */
const upi = (amount: string, utr: string, over: Parameters<typeof goodRaw>[0] = {}) =>
  writeMockPng(
    goodRaw({
      amount, utr, txn_datetime: '11 Nov 2026, 10:41 am', remarks: null,
      payer: { name: CLIENT, vpa: 'dvetri@okhdfc', account_masked: null, bank: 'HDFC Bank' },
      payee: { name: 'Ravi Kumar', vpa: 'ravikumar@okaxis', account_masked: null, bank: 'Axis Bank' },
      ...over,
    }),
    { seed: seed++ },
  );

/** A WhatsApp message as the webhook stores it (caption kept with the attachment), then ingest-media → extract. */
async function send(file: Buffer, caption: string | null, opts: { mime?: string; name?: string; waMessageId?: string } = {}) {
  const mime = opts.mime ?? 'image/png';
  const doc = mime !== 'image/png';
  const [c] = await withFirm(firmId, (tx) =>
    tx.insert(captures).values({
      firmId, clientId: g.clientId, clientGroupId: g.groupId, waMessageId: opts.waMessageId ?? `CF${randomUUID().slice(0, 12)}`, senderName: 'Owner', messageTs: MSG_TS,
      rawMessage: { key: { id: 'x' } }, status: 'received', caption, kind: doc ? 'document' : 'image', mime,
      ...(doc ? { documentMime: mime, documentName: opts.name ?? 'file.pdf' } : {}),
    }).onConflictDoNothing({ target: [captures.waMessageId, captures.clientGroupId] }).returning(),
  );
  if (!c) return { c: null, ingest: null };
  events.length = 0;
  const ingest = await ingestMedia(firmId, c.id, { download: async () => { events.push('download file'); return { base64: file.toString('base64'), mimetype: mime }; } });
  return { c, ingest };
}
async function viaImage(file: Buffer, caption: string | null) {
  const { c } = await send(file, caption);
  const out = await processExtract(firmId, c!.id, deps);
  return { c: c!, out, t: (await entryOf(c!.id))! };
}

const entryOf = async (captureId: string) => (await withFirm(firmId, (tx) => tx.select().from(transactions).where(eq(transactions.captureId, captureId))))[0];
const captureRow = async (id: string) => (await withFirm(firmId, (tx) => tx.select().from(captures).where(eq(captures.id, id))))[0]!;

/** The active Books voucher of an entry, as its lines: "Dr Rent 5000.00". */
async function voucherOf(transactionId: string): Promise<string[] | null> {
  return withFirm(firmId, async (tx) => {
    const [p] = await tx.select().from(deCapturePostings).where(eq(deCapturePostings.transactionId, transactionId));
    if (!p?.voucherId || p.status !== 'posted') return null;
    const [v] = await tx.select().from(deVouchers).where(eq(deVouchers.id, p.voucherId));
    if (v?.status !== 'active') return null;
    const lines = await tx
      .select({ name: deLedgers.name, type: deVoucherEntries.entryType, amount: deVoucherEntries.amountPaise })
      .from(deVoucherEntries)
      .innerJoin(deLedgers, eq(deLedgers.id, deVoucherEntries.ledgerId))
      .where(eq(deVoucherEntries.voucherId, p.voucherId))
      .orderBy(deVoucherEntries.position);
    return lines.map((l) => `${l.type === 'dr' ? 'Dr' : 'Cr'} ${l.name} ${(Number(l.amount) / 100).toFixed(2)}`);
  });
}
const activeVouchersFor = async (ids: string[]) =>
  withFirm(firmId, async (tx) => {
    const ps = await tx.select({ v: deCapturePostings.voucherId }).from(deCapturePostings).where(inArray(deCapturePostings.transactionId, ids));
    const vs = ps.map((p) => p.v).filter((v): v is string => !!v);
    return vs.length ? (await tx.select().from(deVouchers).where(and(inArray(deVouchers.id, vs), eq(deVouchers.status, 'active')))).length : 0;
  });
const sync = () => booksSync(firmId, g.clientId);
const bankCredit = (lines: string[] | null, amount: string) => lines?.some((l) => l.startsWith('Cr Bank') && l.endsWith(amount));

describe('caption first', () => {
  it('(1) the caption is captured and read before the attachment is downloaded or read', async () => {
    const { c } = await send(upi('₹5,000.00', '331100000001'), 'Digital Vetri office rent payment to Ravi');
    expect(events[0]).toBe('download file');
    const stored = await captureRow(c!.id);
    // Read at intake, before the file came down: company, purpose and party are on the capture.
    expect(stored.captionIntent).toMatchObject({ v: 2, company: CLIENT, party: 'Ravi', head: { name: 'Rent' } });
    await processExtract(firmId, c!.id, deps);
    expect(primary.seen.at(-1)).toEqual({ caption: 'Digital Vetri office rent payment to Ravi', storedFirst: true });
  });

  it('"Purchased in store" on a paid screenshot is booked to Purchases, not held', async () => {
    const x = await viaImage(upi('₹379.00', '331100000379', { payee: { name: 'RAVI DEPARTMENTAL STORE', vpa: 'ravistore@okaxis', account_masked: null, bank: null } }), 'Purchased in store');
    expect(x.t.reviewState).toBe('auto_approved');
    await sync();
    const v = await voucherOf(x.t.id);
    expect(v).toContain('Dr Purchases 379.00');
    expect(bankCredit(v, '379.00')).toBe(true);
  });

  it('"Toy purchase / buy" on a paid screenshot is booked to Purchases', async () => {
    const x = await viaImage(upi('₹409.00', '331100000409', { payee: { name: 'Flipkart', vpa: 'flipkart.hypg@yespay', account_masked: null, bank: null } }), 'Toy purchase / buy');
    expect(x.t.reviewState).toBe('auto_approved');
    await sync();
    const v = await voucherOf(x.t.id);
    expect(v).toContain('Dr Purchases 409.00');
    expect(bankCredit(v, '409.00')).toBe(true);
  });

  it('(2)(3) the caption reaches the AI read and the accounting: same person and amount, different captions → different heads', async () => {
    const rent = await viaImage(upi('₹5,000.00', '331100000002'), 'Digital Vetri office rent payment to Ravi');
    const repair = await viaImage(upi('₹5,000.00', '331100000003'), 'Digital Vetri paid Ravi for electrical repair');
    for (const x of [rent, repair]) expect(x.t.reviewState).toBe('auto_approved');
    expect(primary.seen.slice(-2).map((s) => s.caption)).toEqual(['Digital Vetri office rent payment to Ravi', 'Digital Vetri paid Ravi for electrical repair']);
    expect((rent.t.extractionRaw as { caption?: { purpose: string } }).caption?.purpose).toBe('office rent payment');
    await sync();
    const a = await voucherOf(rent.t.id), b = await voucherOf(repair.t.id);
    console.log('rent →', a, '\nrepair →', b);
    expect(a).toContain('Dr Rent 5000.00');
    expect(bankCredit(a, '5000.00')).toBe(true);
    expect(b).toContain('Dr Repairs & Maintenance 5000.00');
    expect(bankCredit(b, '5000.00')).toBe(true);
    // never the recipient's or the company's name as the ledger
    expect([...a!, ...b!].some((l) => /Ravi|Vetri/.test(l))).toBe(false);
  });

  it('(4) the company in the caption: this client posts; another client of the firm is held, not posted to these Books', async () => {
    const own = await viaImage(upi('₹1,200.00', '331100000004'), 'Digital Vetri courier charges paid to Ravi');
    expect(own.t.reviewState).toBe('auto_approved');
    const other = await viaImage(upi('₹1,300.00', '331100000005'), 'Kumar Traders shop rent paid to Ravi');
    expect(other.t.validationFlags).toContain('CAPTION_COMPANY_MISMATCH');
    expect(other.t.reviewState).toBe('needs_review');
    expect(holdKind(other.t.validationFlags)).toBe('correction');
    await sync();
    expect(await voucherOf(own.t.id)).toContain('Dr Courier Charges 1200.00');
    expect(await voucherOf(other.t.id)).toBeNull();
  });

  it('(5)(6) caption vs attachment: a different amount or person is held for clarification — not Review, not Recheck, not Books', async () => {
    const { inReviewQueue } = await import('@ledgerlens/modules/review/server/review-filter');
    const amount = await viaImage(upi('₹5,000.00', '331100000006'), 'Digital Vetri rent 6000 to Ravi');
    const person = await viaImage(upi('₹5,000.00', '331100000007'), 'rent paid to Suresh');
    expect(amount.t.validationFlags).toContain('CAPTION_AMOUNT_MISMATCH');
    expect(person.t.validationFlags).toContain('CAPTION_PARTY_MISMATCH');
    for (const x of [amount, person]) {
      expect(x.t.reviewState).toBe('needs_review');
      expect(x.t.amountPaise).toBe(500_000); // the attachment's figure is kept; nothing picked from the caption
      expect(holdKind(x.t.validationFlags)).toBe('correction');
      const queued = await withFirm(firmId, (tx) => tx.select({ id: transactions.id }).from(transactions).where(and(eq(transactions.id, x.t.id), inReviewQueue())));
      expect(queued).toHaveLength(0);
    }
    await sync();
    expect(await voucherOf(amount.t.id)).toBeNull();
    expect(await voucherOf(person.t.id)).toBeNull();
  });

  it('(7) no caption: it waits in Suspense — never an expense, never a ledger named after the recipient', async () => {
    const x = await viaImage(upi('₹750.00', '331100000008'), null);
    expect(x.t.reviewState).toBe('auto_approved');
    expect((await captureRow(x.c.id)).captionIntent).toBeNull();
    expect(primary.seen.at(-1)?.caption).toBeNull();
    await sync();
    const v = await voucherOf(x.t.id);
    expect(v).toContain('Dr Suspense A/c 750.00');
    expect(v!.some((l) => /Ravi/.test(l))).toBe(false);
  });

  it('(8) a plain text message is read the same way and posts: Dr Rent / Cr Bank', async () => {
    const [c] = await withFirm(firmId, (tx) => tx.insert(captures).values({
      firmId, clientId: g.clientId, clientGroupId: g.groupId, waMessageId: `CT${randomUUID().slice(0, 12)}`, messageTs: MSG_TS, kind: 'text',
      textBody: 'Digital Vetri office rent 8,000 paid to Ravi gpay', status: 'queued',
    }).returning());
    expect(await parseTextCapture(firmId, c!.id)).toMatchObject({ status: 'entry', action: 'new', reviewState: 'auto_approved' });
    expect((await captureRow(c!.id)).captionIntent).toMatchObject({ company: CLIENT, party: 'Ravi', amountPaise: 800_000 });
    const t = (await entryOf(c!.id))!;
    await sync();
    const v = await voucherOf(t.id);
    expect(v).toContain('Dr Rent 8000.00');
    expect(bankCredit(v, '8000.00')).toBe(true);
  });

  it('(9) PDF and image attachments keep their captions: Documents sorter and invoice reader get it; a ZIP passes it on', async () => {
    const caption = 'Digital Vetri paid Ravi Electricals for electrical repair';
    const bill: InvoiceRaw = {
      seller_name: 'Ravi Electricals', seller_gstin: '', buyer_name: CLIENT, buyer_gstin: '', invoice_no: 'RE/77', invoice_date: '10/11/2026', hsn: '',
      description: 'Wiring work', taxable_value: '2,400.00', cgst: '', sgst: '', igst: '', cess: '', round_off: '', total: '2,400.00', is_credit_or_debit_note: false,
    };
    const pdf = await writeMockPdf({ invoices: [bill] });
    const { c, ingest } = await send(pdf, caption, { mime: 'application/pdf', name: 'RE-77.pdf' });
    expect(ingest).toHaveProperty('documentId');
    expect((await captureRow(c!.id)).captionIntent).toMatchObject({ head: { name: 'Repairs & Maintenance' } });
    const documentId = (ingest as { documentId: string }).documentId;
    const sortSeen: (string | null | undefined)[] = [];
    const sorter: DocumentSorter = {
      async sort(input: DocSortInput) {
        sortSeen.push(input.caption);
        return { docType: 'expense_bill', confidence: 0.95, readable: true, unreadableReason: '', period: '', party: 'Ravi Electricals', summary: 'bill', model: 'mock', costMicroUsd: 0 };
      },
    };
    expect(await sortDocument(firmId, documentId, { sorter })).toMatchObject({ status: 'sorted' });
    const readSeen: (string | null | undefined)[] = [];
    const extractor = new (class extends MockInvoiceExtractor {
      override async extract(input: { file: Buffer; mime: string; caption?: string | null }) {
        readSeen.push(input.caption);
        return super.extract(input);
      }
    })();
    expect(await enterDocument(firmId, documentId, { extractor })).toMatchObject({ state: 'entered', entries: 1 });
    expect(sortSeen).toEqual([caption]);
    expect(readSeen).toEqual([caption]);
    const [t] = await withFirm(firmId, (tx) => tx.select().from(transactions).where(eq(transactions.documentId, documentId)));
    expect((t!.extractionRaw as { caption?: { purpose: string } }).caption?.purpose).toBe('for electrical repair');
    await sync();
    const v = await voucherOf(t!.id);
    console.log('pdf bill →', v);
    expect(v).toContain('Dr Repairs & Maintenance 2400.00');

    // A ZIP: every file inside keeps the message's caption and its reading.
    const zip = new JSZip();
    zip.file('shot.png', upi('₹950.00', '331100000009'));
    const z = await send(Buffer.from(await zip.generateAsync({ type: 'nodebuffer' })), 'Digital Vetri tea and snacks paid to Ravi', { mime: 'application/zip', name: 'proofs.zip' });
    const [child] = await withFirm(firmId, (tx) => tx.select().from(captures).where(eq(captures.waMessageId, `${z.c!.waMessageId}#zip-0`)));
    expect(child).toMatchObject({ caption: 'Digital Vetri tea and snacks paid to Ravi', captionIntent: expect.objectContaining({ head: { name: 'Staff Welfare', under: 'Indirect Expenses' } }) });
    await ingestMedia(firmId, child!.id);
    await processExtract(firmId, child!.id, deps);
    await sync();
    expect(await voucherOf((await entryOf(child!.id))!.id)).toContain('Dr Staff Welfare 950.00');
  });

  it('(10) a retry never reads a successfully read attachment again — the stored read and caption reading are reused', async () => {
    const file = upi('₹2,000.00', '331100000010');
    const x = await viaImage(file, 'Digital Vetri rent to Ravi');
    const paid = readCounts.paid, reused = readCounts.reused;
    const readsBefore = primary.seen.length;
    // The job runs again after its read succeeded (a crash before the entry was saved, a BullMQ retry): the capture is
    // queued again with no entry.
    await withFirm(firmId, async (tx) => {
      await tx.delete(transactions).where(eq(transactions.id, x.t.id));
      // marks the stored caption reading, to see that the retry uses it rather than reading the caption again
      const stored = (await tx.select({ i: captures.captionIntent }).from(captures).where(eq(captures.id, x.c.id)))[0]!.i!;
      await tx.update(captures).set({ status: 'queued', captionIntent: { ...stored, purpose: 'rent stored' } }).where(eq(captures.id, x.c.id));
    });
    const again = await processExtract(firmId, x.c.id, deps);
    expect(again).toMatchObject({ status: 'extracted' });
    expect(readCounts.paid).toBe(paid); // no new paid read
    expect(readCounts.reused).toBe(reused + 1);
    expect(primary.seen.length).toBe(readsBefore); // the reader was not called at all
    expect(((await entryOf(x.c.id))!.extractionRaw as { caption?: { purpose: string } }).caption?.purpose).toBe('rent stored');
    const sha = createHash('sha256').update(file).digest('hex');
    expect((await captureRow(x.c.id)).imageSha256).toBe(sha);
  });

  it('(11) the same message delivered twice, or the same screenshot sent again, makes no second voucher', async () => {
    const file = upi('₹3,100.00', '331100000011');
    const waMessageId = `CF${randomUUID().slice(0, 12)}`;
    const first = await send(file, 'Digital Vetri rent paid to Ravi', { waMessageId });
    const redelivered = await send(file, 'Digital Vetri rent paid to Ravi', { waMessageId });
    expect(redelivered.c).toBeNull(); // the webhook's (message, group) key: no second capture
    await processExtract(firmId, first.c!.id, deps);
    const resent = await viaImage(file, 'Digital Vetri rent paid to Ravi'); // forwarded again as a new message
    expect(resent.t.reviewState).toBe('duplicate');
    await sync();
    await sync();
    const t1 = (await entryOf(first.c!.id))!;
    expect(await voucherOf(t1.id)).toContain('Dr Rent 3100.00');
    expect(await activeVouchersFor([t1.id, resent.t.id])).toBe(1);
  });

  it('(12) two genuine payments with the same amount and person (different UTRs) are two vouchers', async () => {
    const a = await viaImage(upi('₹4,400.00', '331100000012'), 'Digital Vetri rent paid to Ravi');
    const b = await viaImage(upi('₹4,400.00', '331100000013', { txn_datetime: '11 Nov 2026, 06:15 pm' }), 'Digital Vetri rent paid to Ravi');
    expect([a.t.reviewState, b.t.reviewState]).toEqual(['auto_approved', 'auto_approved']);
    expect(b.t.duplicateOf).toBeNull();
    await sync();
    expect(await voucherOf(a.t.id)).toContain('Dr Rent 4400.00');
    expect(await voucherOf(b.t.id)).toContain('Dr Rent 4400.00');
    expect(await activeVouchersFor([a.t.id, b.t.id])).toBe(2);
  });
});

