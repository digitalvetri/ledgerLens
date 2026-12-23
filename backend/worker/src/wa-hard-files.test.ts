/**
 * Awkward files on both ways in (real Postgres + RLS, Redis, S3; no paid AI): a WhatsApp file (ingest-media) and a file
 * uploaded to Documents (document-sort). Each one ends in a place with a plain reason — never a crash, never retried
 * for ever.
 */
import { randomUUID, createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import PDFDocument from 'pdfkit';
import sharp from 'sharp';
import { MockDocumentSorter } from '@ledgerlens/core/documents';
import { extractGroupMessage } from '@ledgerlens/core/evolution';
import { bankStatements, captures, clientDocuments, closeAppDb, eq, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { keys, putObject } from '@ledgerlens/server';
import { clientFilePasswords, rememberFilePassword } from '@ledgerlens/server/file-passwords';
import { ingestMedia } from './processors/ingest';
import { sortDocument } from './processors/documents';
import { statementIntake } from './processors/statement-intake';

let firmId = '';
let g: Awaited<ReturnType<typeof makeGroup>>;
const sorter = new MockDocumentSorter();
beforeAll(async () => {
  ({ firmId } = await makeFirm());
  g = await makeGroup(firmId, { clientName: 'Hard Files Traders' });
});
afterAll(() => closeAppDb());
const db = <T>(f: Parameters<typeof withFirm<T>>[1]) => withFirm(firmId, f);

// ---- files -------------------------------------------------------------------------------------------------------
function pdf(text: string | null, opts: PDFKit.PDFDocumentOptions = {}): Promise<Buffer> {
  return new Promise((resolve) => {
    const d = new PDFDocument(opts);
    const parts: Buffer[] = [];
    d.on('data', (b: Buffer) => parts.push(b));
    d.on('end', () => resolve(Buffer.concat(parts)));
    if (text) d.text(text);
    else d.rect(50, 50, 300, 200).fill('#888'); // a page with a picture only: what a scanner makes
    d.end();
  });
}
async function xlsx(rows: string[][]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Sheet1');
  for (const r of rows) ws.addRow(r);
  return Buffer.from(await wb.xlsx.writeBuffer());
}
const jpeg = (seed = 1) => sharp({ create: { width: 64, height: 64, channels: 3, background: { r: seed * 40, g: 120, b: 200 } } }).jpeg().toBuffer();
async function docx(text: string): Promise<Buffer> {
  const z = new JSZip();
  z.file('word/document.xml', `<w:document><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`);
  return z.generateAsync({ type: 'nodebuffer' });
}
const zipOf = (files: Record<string, Buffer | string>) => {
  const z = new JSZip();
  for (const [n, b] of Object.entries(files)) z.file(n, b);
  return z.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 1 } });
};
const MB = 1024 * 1024;
let bomb: Buffer; // a small ZIP holding one 101 MB file of zeros
const bombZip = async () => (bomb ??= await zipOf({ 'a.jpg': await jpeg(2), 'huge.pdf': Buffer.alloc(101 * MB) }));

// ---- WhatsApp ----------------------------------------------------------------------------------------------------
async function waSend(file: Buffer, name: string | null, mime: string, caption: string | null = null) {
  const [c] = await db((tx) => tx.insert(captures).values({
    firmId, clientId: g.clientId, clientGroupId: g.groupId, waMessageId: `H${randomUUID().slice(0, 12)}`, senderName: 'Owner', messageTs: new Date(),
    rawMessage: { key: { id: 'x' } }, status: 'received', caption, kind: name ? 'document' : 'image', documentName: name, documentMime: name ? mime : null, mime,
  }).returning());
  const out = (await ingestMedia(firmId, c!.id, { download: async () => ({ base64: file.toString('base64'), mimetype: mime }) })) as Record<string, unknown>;
  return { id: c!.id, out, row: await capture(c!.id) };
}
const capture = async (id: string) => (await db((tx) => tx.select().from(captures).where(eq(captures.id, id))))[0]!;
const zipChildren = async (zipId: string) =>
  (await db((tx) => tx.select().from(captures).where(eq(captures.clientGroupId, g.groupId)))).filter((r) => (r.rawMessage as { zipOf?: string; upload?: { zipOf?: string } } | null)?.zipOf === zipId || (r.rawMessage as { upload?: { zipOf?: string } } | null)?.upload?.zipOf === zipId);
const docRow = async (id: string) => (await db((tx) => tx.select().from(clientDocuments).where(eq(clientDocuments.id, id))))[0]!;

describe('WhatsApp: awkward files', () => {
  it('empty, cut-off, not-a-picture and too-large files fail at once with the reason', async () => {
    const good = await jpeg();
    const cases: [Buffer, string | null, string, string, RegExp][] = [
      [Buffer.alloc(0), 'bill.pdf', 'application/pdf', 'empty', /empty \(0 bytes\)/],
      [good.subarray(0, Math.floor(good.length / 2)), null, 'image/jpeg', 'unreadable', /could not be opened/],
      [Buffer.from('just some text, not a photo'), 'photo.jpg', 'image/jpeg', 'unreadable', /could not be opened/],
      [Buffer.alloc(21 * MB, 7), 'big scan.pdf', 'application/pdf', 'too_large', /larger than 20 MB/],
    ];
    for (const [file, name, mime, failed, reason] of cases) {
      const { out, row } = await waSend(file, name, mime);
      expect(out, `${name ?? 'photo'} ${failed}`).toEqual({ failed });
      expect(row.status).toBe('failed');
      expect(row.error).toMatch(reason);
    }
  });

  it('a locked PDF with no saved password waits in Statements for it; a wrong password in the caption is not kept', async () => {
    const locked = await pdf('Statement of account', { userPassword: 'right99', ownerPassword: 'o' });
    for (const caption of [null, 'password wrong123']) {
      const { out, row } = await waSend(locked, 'scan 12.pdf', 'application/pdf', caption);
      expect(out.statementId, String(caption)).toBeTruthy();
      expect(row.status).toBe('statement');
      expect((await statementIntake(firmId, out.statementId as string)).status).toBe('needs_password');
      const [s] = await db((tx) => tx.select().from(bankStatements).where(eq(bankStatements.id, out.statementId as string)));
      expect(s!.parseStatus).toBe('needs_password');
    }
    expect(await db((tx) => clientFilePasswords(tx, g.clientId))).toEqual([]);
  });

  it('PDF / Excel / CSV that are damaged, empty or scanned reach Documents and end with a reason or a type', async () => {
    const cases: [Buffer, string, string, RegExp | null][] = [
      [Buffer.from('%PDF-1.4 \x00\x01 garbage that is not a pdf'), 'bill 7.pdf', 'application/pdf', /PDF is damaged/],
      [await pdf(null), 'scan 3.pdf', 'application/pdf', null],
      [Buffer.from('PK\x03\x04 broken excel bytes'), 'sales.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', /Excel file is damaged/],
      [await xlsx([]), 'blank.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', /no data/],
      [Buffer.from('Invoice No,Party,Amount\n'), 'list.csv', 'text/csv', null],
    ];
    for (const [file, name, mime, reason] of cases) {
      const { out, row } = await waSend(file, name, mime);
      expect(out.documentId, name).toBeTruthy();
      expect(row.status, name).toBe('not_payment');
      const o = await sortDocument(firmId, out.documentId as string, { sorter });
      const d = await docRow(out.documentId as string);
      if (reason) {
        expect(o.status, name).toBe('cant_read');
        expect(d.reason, name).toMatch(reason);
      } else expect(['sorted', 'needs_check'], name).toContain(d.status);
    }
  });

  it('a bank-statement CSV with only its header row goes to Statements and ends with a reason', async () => {
    const { out } = await waSend(Buffer.from('Date,Narration,Chq/Ref No,Withdrawal,Deposit,Balance\n'), 'hdfc stmt.csv', 'text/csv');
    expect(out.statementId).toBeTruthy();
    expect(await statementIntake(firmId, out.statementId as string)).toMatchObject({ status: 'failed', error: 'No transactions were found in this file.' });
  });

  it('a ZIP with a mix: photo read, empty file failed, nested ZIP opened, .exe / .docx kept with the reason', async () => {
    const inner = await zipOf({ 'inner photo.jpg': await jpeg(3) });
    const z = await zipOf({ 'photo.jpg': await jpeg(4), 'empty.pdf': Buffer.alloc(0), 'more.zip': inner, 'setup.exe': 'MZ', 'letter.docx': await docx('hi') });
    const { id, out, row } = await waSend(z, 'November.zip', 'application/zip');
    expect(out).toEqual({ unpacked: 3, skipped: 2 });
    expect(row.status).toBe('not_entry');
    expect(row.error).toMatch(/2 file\(s\) in the ZIP were not read/);
    const kids = await zipChildren(id);
    const byName = Object.fromEntries(kids.map((k) => [k.documentName, k]));
    expect(byName['setup.exe']!.error).toMatch(/This file type \(\.exe\) cannot be read/);
    expect(byName['letter.docx']!.error).toMatch(/This file type \(\.docx\) cannot be read/);
    for (const k of kids.filter((k) => k.status === 'received')) await ingestMedia(firmId, k.id);
    expect((await capture(byName['photo.jpg']!.id)).status).toBe('queued');
    expect(await capture(byName['empty.pdf']!.id)).toMatchObject({ status: 'failed', error: expect.stringMatching(/empty/) });
    expect((await capture(byName['more.zip']!.id)).status).toBe('not_entry');
    const grand = await zipChildren(byName['more.zip']!.id);
    expect(grand.map((k) => k.documentName)).toEqual(['inner photo.jpg']);
    await ingestMedia(firmId, grand[0]!.id);
    expect((await capture(grand[0]!.id)).status).toBe('queued');
  });

  it('a damaged ZIP fails with the reason; a ZIP that unpacks past the limit stops there', async () => {
    const bad = await waSend(Buffer.from('PK\x03\x04 not really a zip'), 'files.zip', 'application/zip');
    expect(bad.row).toMatchObject({ status: 'failed', error: expect.stringMatching(/ZIP file is damaged/) });
    const big = await waSend(await bombZip(), 'bomb.zip', 'application/zip');
    expect(big.out).toEqual({ unpacked: 1, skipped: 1 });
    const kids = await zipChildren(big.id);
    expect(kids.find((k) => k.documentName === 'huge.pdf')!.error).toMatch(/larger than 100 MB unpacked/);
  });

  it('Word / text / video / voice notes: refused at the webhook with the reason (or ignored when not a file)', () => {
    const msg = (message: Record<string, unknown>) => ({ key: { id: 'm1', remoteJid: '1203@g.us', fromMe: false, participant: '91@s.whatsapp.net' }, message, messageTimestamp: 1_760_000_000 });
    for (const [fileName, mimetype] of [['letter.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'], ['notes.txt', 'text/plain'], ['clip.mp4', 'video/mp4'], ['voice.ogg', 'audio/ogg']]) {
      const m = extractGroupMessage(msg({ documentMessage: { fileName, mimetype, fileLength: 100 } }));
      expect(m, fileName).toMatchObject({ kind: 'document' });
      expect((m as { unsupported?: string }).unsupported, fileName).toMatch(/cannot be read — send it as PDF, Excel, CSV or a photo/);
    }
    expect(extractGroupMessage(msg({ audioMessage: { mimetype: 'audio/ogg; codecs=opus', ptt: true } }))).toBeNull();
    expect(extractGroupMessage(msg({ videoMessage: { mimetype: 'video/mp4' } }))).toBeNull();
  });

  it('a file of another kind that still reaches ingest-media is kept in Documents with the reason', async () => {
    const { out } = await waSend(Buffer.from('\x00\x00\x00 ftypmp4 video'), 'clip.mp4', 'video/mp4');
    expect(out.documentId).toBeTruthy();
    expect(await sortDocument(firmId, out.documentId as string, { sorter })).toMatchObject({ status: 'cant_read', reason: expect.stringMatching(/Unknown file format \(\.mp4\)/) });
  });

  it('the same file sent twice: one document; the same photo twice carries the same fingerprint for the duplicate check', async () => {
    const bill = await pdf('Tax invoice 555 total 1180');
    const a = await waSend(bill, 'invoice 555.pdf', 'application/pdf');
    const b = await waSend(bill, 'invoice 555 (1).pdf', 'application/pdf');
    expect(b.out.documentId).toBe(a.out.documentId);
    const photo = await jpeg(5);
    const p1 = await waSend(photo, null, 'image/jpeg');
    const p2 = await waSend(photo, null, 'image/jpeg');
    expect(p1.row.status).toBe('queued');
    expect(p2.row.imageSha256).toBe(p1.row.imageSha256);
  });

  it('a capture already handled is never read again (a retried job is a no-op)', async () => {
    const { id } = await waSend(Buffer.alloc(0), 'x.pdf', 'application/pdf');
    expect(await ingestMedia(firmId, id, { download: async () => { throw new Error('must not download'); } })).toEqual({ skipped: 'failed' });
  });
});

// ---- Upload to Documents -----------------------------------------------------------------------------------------
async function upload(fileName: string, body: Buffer, mime = 'application/octet-stream') {
  const id = randomUUID();
  const key = keys.document(firmId, g.clientId, id, fileName);
  await putObject(key, body, mime);
  await db((tx) => tx.insert(clientDocuments).values({ id, firmId, clientId: g.clientId, fileName, mime, bytes: body.length, fileKey: key, sha256: createHash('sha256').update(body).digest('hex') }));
  return id;
}
const kidsOf = (id: string) => db((tx) => tx.select().from(clientDocuments).where(eq(clientDocuments.parentId, id)));

describe('Upload to Documents: awkward files', () => {
  it('files that cannot be read land in "Can\'t read" with the reason, and are kept', async () => {
    const good = await jpeg(6);
    const locked = await pdf('secret', { userPassword: 'abc12', ownerPassword: 'o' });
    const cases: [string, Buffer, RegExp][] = [
      ['empty.jpg', Buffer.alloc(0), /empty/],
      ['half.jpg', good.subarray(0, Math.floor(good.length / 2)), /photo is damaged/],
      ['text.jpg', Buffer.from('hello, not a photo'), /photo is damaged/],
      ['huge.pdf', Buffer.alloc(101 * MB, 1), /larger than 100 MB/],
      ['locked.pdf', locked, /Password-protected PDF.*password/],
      ['broken.pdf', Buffer.from('%PDF-1.7 \x00 broken'), /PDF is damaged/],
      ['broken.xlsx', Buffer.from('PK\x03\x04 nope'), /Excel file is damaged/],
      ['blank.xlsx', await xlsx([]), /no data/],
      ['clip.mp4', Buffer.from('\x00\x00\x00 ftypmp4'), /Unknown file format \(\.mp4\)/],
      ['voice.ogg', Buffer.from('OggS\x00'), /Unknown file format \(\.ogg\)/],
      ['files.zip', Buffer.from('PK\x03\x04 broken zip'), /ZIP file is damaged/],
    ];
    for (const [name, body, reason] of cases) {
      const id = await upload(name, body);
      expect(await sortDocument(firmId, id, { sorter }), name).toMatchObject({ status: 'cant_read' });
      const r = await docRow(id);
      expect(r.status, name).toBe('cant_read');
      expect(r.reason, name).toMatch(reason);
      expect(r.fileKey, name).toBeTruthy();
    }
  });

  it('a locked PDF stays waiting with a wrong saved password, and opens once the right one is given', async () => {
    const h = await makeGroup(firmId, { clientName: 'Locked Files Co', name: 'locked' });
    const id = randomUUID();
    const body = await pdf('Statement of account', { userPassword: 'good77', ownerPassword: 'o' });
    const key = keys.document(firmId, h.clientId, id, 'scan.pdf');
    await putObject(key, body, 'application/pdf');
    await db((tx) => tx.insert(clientDocuments).values({ id, firmId, clientId: h.clientId, fileName: 'scan.pdf', mime: 'application/pdf', bytes: body.length, fileKey: key, sha256: 'x' }));
    await db((tx) => rememberFilePassword(tx, h.clientId, ['wrong11']));
    expect(await sortDocument(firmId, id, { sorter })).toMatchObject({ status: 'cant_read', reason: expect.stringMatching(/Password-protected/) });
    await db((tx) => rememberFilePassword(tx, h.clientId, ['good77']));
    await db((tx) => tx.update(clientDocuments).set({ status: 'uploaded' }).where(eq(clientDocuments.id, id)));
    expect((await sortDocument(firmId, id, { sorter })).status).not.toBe('cant_read');
  });

  it('readable but unusual files are kept and sorted or sent for a check: scanned PDF, header-only CSV, Word, text', async () => {
    const cases: [string, Buffer][] = [
      ['scan 9.pdf', await pdf(null)],
      ['bank stmt.csv', Buffer.from('Date,Narration,Withdrawal,Deposit,Balance\n')],
      ['letter.docx', await docx('Loan sanction letter')],
      ['notes.txt', Buffer.from('meet at 4')],
    ];
    for (const [name, body] of cases) {
      const id = await upload(name, body);
      const o = await sortDocument(firmId, id, { sorter });
      expect(['sorted', 'needs_check'], name).toContain(o.status);
    }
  });

  it('a ZIP with a mix: every file becomes its own document and ends with a type or a reason', async () => {
    const inner = await zipOf({ 'inner.jpg': await jpeg(7) });
    const id = await upload('papers.zip', await zipOf({ 'photo.jpg': await jpeg(8), 'empty.pdf': Buffer.alloc(0), 'more.zip': inner, 'setup.exe': 'MZ', 'letter.docx': await docx('hello') }), 'application/zip');
    expect(await sortDocument(firmId, id, { sorter })).toMatchObject({ status: 'unpacked' });
    const kids = await kidsOf(id);
    expect(kids.map((k) => k.fileName).sort()).toEqual(['empty.pdf', 'letter.docx', 'more.zip', 'photo.jpg', 'setup.exe']);
    const out: Record<string, string> = {};
    for (const k of kids) out[k.fileName] = (await sortDocument(firmId, k.id, { sorter })).status;
    expect(out).toMatchObject({ 'empty.pdf': 'cant_read', 'setup.exe': 'cant_read', 'more.zip': 'unpacked' });
    expect(['sorted', 'needs_check']).toContain(out['photo.jpg']);
    expect(['sorted', 'needs_check']).toContain(out['letter.docx']);
    expect((await docRow(kids.find((k) => k.fileName === 'setup.exe')!.id)).reason).toMatch(/Unknown file format \(\.exe\)/);
    const nested = kids.find((k) => k.fileName === 'more.zip')!;
    expect((await kidsOf(nested.id)).map((k) => k.fileName)).toEqual(['inner.jpg']);
  });

  it('a ZIP bomb: the oversized file is left inside with the reason, the rest is taken out', async () => {
    const id = await upload('bomb.zip', await bombZip(), 'application/zip');
    expect(await sortDocument(firmId, id, { sorter })).toMatchObject({ status: 'unpacked' });
    expect((await kidsOf(id)).map((k) => k.fileName)).toEqual(['a.jpg']);
    expect((await docRow(id)).summary).toMatch(/1 file taken out of the ZIP \(huge\.pdf is larger than 100 MB\)/);
  });

  it('a ZIP with nothing usable inside is "Can\'t read" with the reason', async () => {
    const id = await upload('only junk.zip', await zipOf({ '__MACOSX/._x': 'x', '.DS_Store': 'x' }), 'application/zip');
    expect(await sortDocument(firmId, id, { sorter })).toMatchObject({ status: 'cant_read', reason: expect.stringMatching(/ZIP folder is empty/) });
  });

  it('the same file uploaded twice: both kept, same fingerprint (the entry step makes no second entry)', async () => {
    const body = await pdf('Tax invoice 901 total 2360');
    const a = await upload('inv 901.pdf', body);
    const b = await upload('inv 901 copy.pdf', body);
    await sortDocument(firmId, a, { sorter });
    await sortDocument(firmId, b, { sorter });
    expect((await docRow(a)).sha256).toBe((await docRow(b)).sha256);
  });

  it('a document already sorted is not sorted again by a stray retry', async () => {
    const id = await upload('done.txt', Buffer.from('hello'));
    await sortDocument(firmId, id, { sorter });
    expect(await sortDocument(firmId, id, { sorter })).toEqual({ status: 'skipped' });
  });
});
