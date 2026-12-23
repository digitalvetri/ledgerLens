/**
 * Gate 2 (Books & Tally ingestion) — real Postgres (RLS), Redis and S3:
 * text messages by rules, document routing, document_type routing after extraction, bill ↔ screenshot merge.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { MockExtractor, writeMockPng } from '@ledgerlens/core';
import { billRaw, goodRaw, otherRaw } from '@ledgerlens/core/testutil';
import { writeMockPdf } from '@ledgerlens/core/mockpdf';
import { makeStatementPdf } from '@ledgerlens/core/statement-pdf-make';
import { and, bankAccounts, bankStatements, captures, clientDocuments, closeAppDb, entryProofs, eq, transactions, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { putObject } from '@ledgerlens/server';
import { ingestMedia } from './processors/ingest';
import { processExtract } from './processors/extract';
import { parseTextCapture } from './processors/parse-text';

const MSG_TS = new Date('2026-11-12T06:30:00Z'); // 12:00 IST
const extractors = { primary: new MockExtractor({ modelName: 'claude-haiku-5-5' }), fallback: new MockExtractor({ modelName: 'claude-sonnet-5-5' }) };
let firmId: string;

type G = Awaited<ReturnType<typeof makeGroup>>;
async function newCapture(g: G, v: Partial<typeof captures.$inferInsert> = {}) {
  return withFirm(firmId, async (tx) => {
    const [c] = await tx
      .insert(captures)
      .values({ firmId, clientId: g.clientId, clientGroupId: g.groupId, waMessageId: `B${randomUUID().slice(0, 12)}`, senderName: 'Suresh', messageTs: MSG_TS, rawMessage: { key: { id: 'x' } }, status: 'received', ...v })
      .returning();
    return c!;
  });
}
const dl = (buf: Buffer, mimetype: string) => async () => ({ base64: buf.toString('base64'), mimetype });
const storePdf = async (buf: Buffer) => {
  const key = `${firmId}/test/${randomUUID()}.pdf`;
  await putObject(key, buf, 'application/pdf');
  return key;
};
async function viaImage(g: G, png: Buffer, caption: string | null = null) {
  const c = await newCapture(g, { caption });
  const r = await ingestMedia(firmId, c.id, { download: dl(png, 'image/png') });
  return { c, r };
}
async function viaDocument(g: G, buf: Buffer, mime: string, name: string) {
  const c = await newCapture(g, { kind: 'document', documentMime: mime, documentName: name, mime });
  const r = await ingestMedia(firmId, c.id, { download: dl(buf, mime) });
  return { c, r };
}
const entryOf = (captureId: string) => withFirm(firmId, async (tx) => (await tx.select().from(transactions).where(eq(transactions.captureId, captureId)))[0]);
const proofsOf = (entryId: string) => withFirm(firmId, (tx) => tx.select().from(entryProofs).where(eq(entryProofs.transactionId, entryId)));
const captureRow = (id: string) => withFirm(firmId, async (tx) => (await tx.select().from(captures).where(eq(captures.id, id)))[0]!);

beforeAll(async () => {
  ({ firmId } = await makeFirm());
});
afterAll(() => closeAppDb());

describe('text messages (rules only)', () => {
  let g: G;
  beforeAll(async () => {
    g = await makeGroup(firmId, { clientName: 'Text Client' });
  });

  it('"tea 40 cash" → an entry on the client\'s Cash account (Cash Book)', async () => {
    const c = await newCapture(g, { kind: 'text', textBody: 'tea 40 cash', status: 'queued' });
    const out = await parseTextCapture(firmId, c.id);
    expect(out).toMatchObject({ status: 'entry', action: 'new' });
    const t = (await entryOf(c.id))!;
    const [cash] = await withFirm(firmId, (tx) => tx.select().from(bankAccounts).where(and(eq(bankAccounts.clientId, g.clientId), eq(bankAccounts.kind, 'cash'))));
    console.log('tea 40 cash →', { amount: t.amountPaise, direction: t.direction, payMode: t.payMode, account: t.accountId === cash!.id ? 'Cash' : t.accountId, source: t.source });
    expect(t).toMatchObject({ amountPaise: 4000, direction: 'outflow', payMode: 'cash', source: 'text', accountId: cash!.id });
    expect((await proofsOf(t.id)).map((p) => p.kind)).toEqual(['text']);
  });

  it('normal chat → not_entry (hidden), no entry', async () => {
    const c = await newCapture(g, { kind: 'text', textBody: 'ok sir thank you', status: 'queued' });
    expect(await parseTextCapture(firmId, c.id)).toEqual({ status: 'not_entry' });
    expect((await captureRow(c.id)).status).toBe('not_entry');
    expect(await entryOf(c.id)).toBeUndefined();
  });

  it('two different amounts → Review with MULTI_AMOUNT', async () => {
    const c = await newCapture(g, { kind: 'text', textBody: 'paid 500 and 700 to ravi', status: 'queued' });
    await parseTextCapture(firmId, c.id);
    const t = (await entryOf(c.id))!;
    expect(t.reviewState).toBe('needs_review');
    expect(t.validationFlags).toContain('MULTI_AMOUNT');
  });

  it('running parse-text twice does not create a second entry', async () => {
    const c = await newCapture(g, { kind: 'text', textBody: 'petrol 500 cash', status: 'queued' });
    await parseTextCapture(firmId, c.id);
    expect(await parseTextCapture(firmId, c.id)).toMatchObject({ status: 'skipped' });
  });
});

describe('document routing (ingest-media, §5.1)', () => {
  let g: G;
  beforeAll(async () => {
    g = await makeGroup(firmId, { clientName: 'Routing Client' });
  });

  it('xlsx and csv documents → statements inbox', async () => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet('s').addRows([['Date', 'Narration', 'Debit', 'Credit', 'Balance'], ['01/11/2026', 'UPI/330100000001/x', '100', '', '900']]);
    const xlsx = Buffer.from(await wb.xlsx.writeBuffer());
    const a = await viaDocument(g, xlsx, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'hdfc-nov.xlsx');
    const b = await viaDocument(g, Buffer.from('Date,Narration,Debit,Credit,Balance\n01/11/2026,x,1,,99\n'), 'text/csv', 'sbi.csv');
    for (const x of [a, b]) {
      expect(x.r).toHaveProperty('statementId');
      expect((await captureRow(x.c.id)).status).toBe('statement');
    }
    const [s] = await withFirm(firmId, (tx) => tx.select().from(bankStatements).where(eq(bankStatements.captureId, a.c.id)));
    expect(s).toMatchObject({ source: 'whatsapp', fileKind: 'xlsx', fileName: 'hdfc-nov.xlsx', parseStatus: 'queued' });
  });

  it('PDF named as a statement / bank → statements inbox; any other PDF → client Documents', async () => {
    const stmt = await makeStatementPdf({ bank: 'sbi', accountNo: '00000034567894417', holder: 'Routing Client', opening: 1_000_00, lines: [{ date: new Date('2026-11-02T05:00:00Z'), narration: 'UPI/330100000002/Kumar', debit: 500_00 }, { date: new Date('2026-11-03T05:00:00Z'), narration: 'NEFT ACME', credit: 2_000_00 }] });
    for (const name of ['sbi-nov.pdf', 'Bank statement Nov.pdf', 'City Union Bank 6509.pdf', 'HDFC_stmt.pdf']) {
      const a = await viaDocument(g, stmt, 'application/pdf', name);
      expect(a.r).toHaveProperty('statementId');
    }
    const inv = await writeMockPdf(billRaw({ merchant_name: 'Acme Supplies', bill_no: 'INV-9', bill_date: '11/11/2026', total_amount: '5,900.00', totals_seen: ['5,000.00', '5,900.00'] }), { title: 'TAX INVOICE', lines: ['Acme Supplies', 'Invoice INV-9', 'Grand total 5,900.00'] });
    const b = await viaDocument(g, inv, 'application/pdf', 'invoice.pdf');
    expect(b.r).toHaveProperty('documentId');
    expect((await captureRow(b.c.id)).status).toBe('not_payment');
    const [d] = await withFirm(firmId, (tx) => tx.select().from(clientDocuments).where(eq(clientDocuments.captureId, b.c.id)));
    expect(d).toMatchObject({ fileName: 'invoice.pdf', status: 'uploaded' });
    // A statement PDF not named as one still goes to Documents (Documents files it in Statements when it sorts it).
    const u = await viaDocument(g, stmt, 'application/pdf', 'nov-2026.pdf');
    expect(u.r).toHaveProperty('documentId');
  });

  it('ZIP → each PDF / CSV / image inside becomes its own capture; other files skipped', async () => {
    const zip = new JSZip();
    zip.file('bills/shop.png', writeMockPng(goodRaw({ utr: '330100000020' }), { seed: 50 }));
    zip.file('sbi.csv', 'Date,Narration,Debit,Credit,Balance\n01/11/2026,x,1,,99\n');
    zip.file('notes.docx', 'not read');
    zip.file('__MACOSX/._shop.png', 'junk');
    const buf = await zip.generateAsync({ type: 'nodebuffer' });
    const z = await viaDocument(g, buf, 'application/zip', 'november.zip');
    expect(z.r).toMatchObject({ unpacked: 2 });
    expect((await captureRow(z.c.id)).status).toBe('not_entry');
    const kids = await withFirm(firmId, (tx) =>
      tx.select().from(captures).where(and(eq(captures.clientGroupId, g.groupId), eq(captures.status, 'received'))),
    );
    const mine = kids.filter((k) => k.waMessageId.startsWith(`${z.c.waMessageId}#zip-`));
    expect(mine.map((k) => k.documentName).sort()).toEqual(['sbi.csv', 'shop.png']);
    // Each child then routes like a file sent on its own.
    for (const k of mine) await ingestMedia(firmId, k.id);
    expect((await captureRow(mine.find((k) => k.documentName === 'sbi.csv')!.id)).status).toBe('statement');
    expect((await captureRow(mine.find((k) => k.documentName === 'shop.png')!.id)).status).toBe('queued');
  });

  it('CSV / XLSX that is not a bank statement (creditors list) → client Documents, not Statements', async () => {
    const csv = Buffer.from('Party,Bill No,Bill Date,Amount,Due Date\nKumar Yarns,INV-1001,01/11/2026,12000,30/11/2026\n');
    const x = await viaDocument(g, csv, 'text/csv', 'creditors_30nov.csv');
    expect(x.r).toHaveProperty('documentId');
    expect((await captureRow(x.c.id)).status).toBe('not_payment');
    const st = await withFirm(firmId, (tx) => tx.select().from(bankStatements).where(eq(bankStatements.captureId, x.c.id)));
    expect(st).toHaveLength(0);
    const [d] = await withFirm(firmId, (tx) => tx.select().from(clientDocuments).where(eq(clientDocuments.captureId, x.c.id)));
    expect(d).toMatchObject({ fileName: 'creditors_30nov.csv', status: 'uploaded' });
  });

  it('.xml / .json / .xls → filed in the client Documents (sorted there), no entry', async () => {
    const files: [Buffer, string, string][] = [
      [Buffer.from('<ENVELOPE><BODY/></ENVELOPE>'), 'application/xml', 'tally-daybook.xml'],
      [Buffer.from('{"vouchers":[]}'), 'application/json', 'export.json'],
      [Buffer.from('old excel bytes'), 'application/vnd.ms-excel', 'sales-2025.xls'],
    ];
    for (const [buf, mime, name] of files) {
      const x = await viaDocument(g, buf, mime, name);
      expect(x.r).toHaveProperty('documentId');
      const row = await captureRow(x.c.id);
      expect(row.status).toBe('not_payment');
      const [d] = await withFirm(firmId, (tx) => tx.select().from(clientDocuments).where(eq(clientDocuments.captureId, x.c.id)));
      expect(d).toMatchObject({ fileName: name, status: 'uploaded', clientId: g.clientId });
    }
  });

  it('ZIP with nothing usable inside → failed with a reason', async () => {
    const zip = new JSZip();
    zip.file('notes.docx', 'x');
    zip.file('readme.txt', 'x');
    const z = await viaDocument(g, await zip.generateAsync({ type: 'nodebuffer' }), 'application/zip', 'x.zip');
    expect(z.r).toMatchObject({ failed: 'zip' });
    expect((await captureRow(z.c.id)).error).toMatch(/no PDF, Excel, CSV, XML, JSON or image/);
  });

  it('caption "bank statement" on a photo → statements inbox without AI', async () => {
    const { c, r } = await viaImage(g, writeMockPng(goodRaw({ utr: '330100000003' }), { seed: 31 }), 'Oct bank statement');
    expect(r).toHaveProperty('statementId');
    expect((await captureRow(c.id)).status).toBe('statement');
  });
});

describe('routing by document_type after extraction (§5.5)', () => {
  let g: G;
  beforeAll(async () => {
    g = await makeGroup(firmId, { clientName: 'Classify Client' });
  });

  it('payment_screenshot → normal entry with a screenshot proof', async () => {
    const { c } = await viaImage(g, writeMockPng(goodRaw({ utr: '330100000010', amount: '₹1,111.00' }), { seed: 40 }));
    expect(await processExtract(firmId, c.id, extractors)).toMatchObject({ status: 'extracted' });
    const t = (await entryOf(c.id))!;
    expect(t.source).toBe('screenshot');
    expect((await proofsOf(t.id)).map((p) => [p.kind, p.isPrimary])).toEqual([['screenshot', true]]);
  });

  it('bill → bill entry (merchant as party, bill no, pay mode)', async () => {
    const { c } = await viaImage(g, writeMockPng(billRaw({ merchant_name: 'Sri Murugan Hardware', bill_no: 'SMH/77', bill_date: '12/11/2026', total_amount: '2,222.00', totals_seen: ['2,222.00'], pay_mode_printed: 'upi' }), { seed: 41 }));
    expect(await processExtract(firmId, c.id, extractors)).toMatchObject({ status: 'extracted' });
    const t = (await entryOf(c.id))!;
    expect(t).toMatchObject({ source: 'bill', amountPaise: 222200, partyName: 'Sri Murugan Hardware', billNo: 'SMH/77', payMode: 'upi', direction: 'outflow' });
  });

  it('bill PDF (document block path) → bill entry', async () => {
    const pdf = await writeMockPdf(billRaw({ merchant_name: 'Acme Supplies', bill_no: 'INV-10', bill_date: '12/11/2026', total_amount: '3,333.00', totals_seen: ['3,333.00'], pay_mode_printed: 'bank_transfer' }), { title: 'TAX INVOICE', lines: ['Acme', 'INV-10'] });
    // WhatsApp PDFs now go to Documents; the extractor's PDF path (still used for queued PDFs) is tested directly.
    const c = await newCapture(g, { kind: 'document', documentMime: 'application/pdf', documentName: 'inv-10.pdf', mime: 'application/pdf', status: 'queued', originalKey: await storePdf(pdf) });
    expect(await processExtract(firmId, c.id, extractors)).toMatchObject({ status: 'extracted' });
    expect(await entryOf(c.id)).toMatchObject({ source: 'bill', amountPaise: 333300, payMode: 'bank_transfer' });
  });

  it('cash bill → Cash account (never "missing in bank")', async () => {
    const { c } = await viaImage(g, writeMockPng(billRaw({ merchant_name: 'Tea Stall', bill_no: '12', bill_date: '12/11/2026', total_amount: '60.00', totals_seen: ['60.00'], pay_mode_printed: 'cash' }), { seed: 42 }));
    await processExtract(firmId, c.id, extractors);
    const t = (await entryOf(c.id))!;
    const [cash] = await withFirm(firmId, (tx) => tx.select().from(bankAccounts).where(and(eq(bankAccounts.clientId, g.clientId), eq(bankAccounts.kind, 'cash'))));
    expect(t.accountId).toBe(cash!.id);
  });

  it("the client's own sales invoice → inflow", async () => {
    const { c } = await viaImage(g, writeMockPng(billRaw({ merchant_name: 'Classify Client', bill_no: 'S-1', bill_date: '12/11/2026', total_amount: '9,999.00', totals_seen: ['9,999.00'] }), { seed: 43 }));
    await processExtract(firmId, c.id, extractors);
    expect((await entryOf(c.id))!.direction).toBe('inflow');
  });

  it('bill with two totals and no clear grand total → Review (MULTI_TOTAL)', async () => {
    const { c } = await viaImage(g, writeMockPng(billRaw({ merchant_name: 'Confusing Mart', bill_no: '5', bill_date: '12/11/2026', total_amount: null, totals_seen: ['450.00', '540.00'] }), { seed: 44 }));
    await processExtract(firmId, c.id, extractors);
    const t = (await entryOf(c.id))!;
    expect(t.reviewState).toBe('needs_review');
    expect(t.validationFlags).toContain('MULTI_TOTAL');
  });

  it('bank_statement → statements inbox', async () => {
    const { c } = await viaImage(g, writeMockPng({ ...otherRaw(), document_type: 'bank_statement' }, { seed: 45 }));
    const out = await processExtract(firmId, c.id, extractors);
    expect(out).toMatchObject({ status: 'statement' });
    expect((await captureRow(c.id)).status).toBe('statement');
  });

  it('other → not_payment', async () => {
    const { c } = await viaImage(g, writeMockPng(otherRaw(), { seed: 46 }));
    expect(await processExtract(firmId, c.id, extractors)).toEqual({ status: 'not_payment' });
  });
});

describe('one payment = one entry (proof merge)', () => {
  let g: G;
  beforeAll(async () => {
    g = await makeGroup(firmId, { clientName: 'Merge Client' });
  });

  it('a bill that duplicates an existing screenshot is attached: one entry, two proof icons', async () => {
    const s = await viaImage(g, writeMockPng(goodRaw({ utr: '330100000020', amount: '₹4,560.00', txn_datetime: '12 Nov 2026, 11:00 am' }), { seed: 50 }));
    await processExtract(firmId, s.c.id, extractors);
    const entry = (await entryOf(s.c.id))!;
    const b = await viaImage(g, writeMockPng(billRaw({ merchant_name: 'Kumar Yarns', bill_no: 'KY-1', bill_date: '12/11/2026', total_amount: '4,560.00', totals_seen: ['4,560.00'], pay_mode_printed: 'upi' }), { seed: 51 }));
    const out = await processExtract(firmId, b.c.id, extractors);
    expect(out).toMatchObject({ status: 'merged', action: 'attach', transactionId: entry.id });
    const proofs = await proofsOf(entry.id);
    console.log('bill + screenshot →', proofs.map((p) => `${p.kind}${p.isPrimary ? ' (primary)' : ''}`));
    expect(proofs.map((p) => p.kind).sort()).toEqual(['bill', 'screenshot']);
    const after = await withFirm(firmId, (tx) => tx.select().from(transactions).where(and(eq(transactions.clientId, g.clientId), eq(transactions.amountPaise, 456000))));
    expect(after).toHaveLength(1);
    expect(after[0]!.billNo).toBe('KY-1');
  });

  it('screenshot after a bill-only entry becomes the primary proof (UTR filled), still one entry', async () => {
    const b = await viaImage(g, writeMockPng(billRaw({ merchant_name: 'Kovai Spares', bill_no: 'KS-9', bill_date: '12/11/2026', total_amount: '7,890.00', totals_seen: ['7,890.00'] }), { seed: 52 }));
    await processExtract(firmId, b.c.id, extractors);
    const entry = (await entryOf(b.c.id))!;
    const s = await viaImage(g, writeMockPng(goodRaw({ utr: '330100000021', amount: '₹7,890.00', txn_datetime: '12 Nov 2026, 1:00 pm' }), { seed: 53 }));
    expect(await processExtract(firmId, s.c.id, extractors)).toMatchObject({ status: 'extracted', transactionId: entry.id, reviewState: 'merged' });
    const [t] = await withFirm(firmId, (tx) => tx.select().from(transactions).where(eq(transactions.id, entry.id)));
    expect(t).toMatchObject({ captureId: s.c.id, source: 'screenshot', utr: '330100000021', billNo: 'KS-9' });
    // The screenshot's time is after its message (DATE_FUTURE): its values replace the bill's, so the entry is held.
    expect(t).toMatchObject({ reviewState: 'needs_review' });
    expect(t!.validationFlags).toContain('DATE_FUTURE');
    const proofs = await proofsOf(entry.id);
    expect(proofs.find((p) => p.isPrimary)!.captureId).toBe(s.c.id);
  });

  it('same merchant + bill no + amount again → duplicate', async () => {
    const raw = billRaw({ merchant_name: 'Repeat Traders', bill_no: 'RT-1', bill_date: '01/11/2026', total_amount: '1,234.00', totals_seen: ['1,234.00'] });
    const a = await viaImage(g, writeMockPng(raw, { seed: 54 }));
    await processExtract(firmId, a.c.id, extractors);
    const b = await viaImage(g, writeMockPng({ ...raw, remarks: 'resent' }, { seed: 55 }));
    await processExtract(firmId, b.c.id, extractors);
    expect((await entryOf(b.c.id))!.reviewState).toBe('duplicate');
  });

  it('two possible entries → Review with POSSIBLE_SAME_PAYMENT', async () => {
    for (const [i, utr] of ['330100000030', '330100000031'].entries()) {
      const s = await viaImage(g, writeMockPng(goodRaw({ utr, amount: '₹999.00', txn_datetime: '12 Nov 2026, 10:00 am' }), { seed: 60 + i }));
      await processExtract(firmId, s.c.id, extractors);
    }
    const b = await viaImage(g, writeMockPng(billRaw({ merchant_name: 'Twin Shop', bill_no: 'T-2', bill_date: '12/11/2026', total_amount: '999.00', totals_seen: ['999.00'] }), { seed: 62 }));
    await processExtract(firmId, b.c.id, extractors);
    const t = (await entryOf(b.c.id))!;
    expect(t.reviewState).toBe('needs_review');
    expect(t.validationFlags).toContain('POSSIBLE_SAME_PAYMENT');
  });
});
