/**
 * Client Documents → sorted. For one uploaded file: open it (a ZIP is unpacked into its own documents), pull out what
 * can be read (PDF / photo as is; Excel, CSV, Word, XML as text), and let the sorter name its type. A file that cannot
 * be opened or made out goes to "Can't read" with the reason; an unsure type goes to "Needs check". Nothing is posted
 * to the books here.
 */
import { parseGstJson } from '@ledgerlens/core/gst-json';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import sharp from 'sharp';
import {
  AnthropicDocumentSorter, docTypeLabel, guessDocType, mirroredType, mixedParts, MockDocumentSorter, type DocPart, type DocSortInput, type DocSortResult, type DocumentSorter,
} from '@ledgerlens/core/documents';
import { docPurpose } from '@ledgerlens/core/document-types';
import { readSheets } from '@ledgerlens/core';
import { readClarifications } from '@ledgerlens/core/clarifications';
import { readCashBook } from '@ledgerlens/core/cash-book';
import { readPaymentRecords } from '@ledgerlens/core/payment-records';
import { registerInvoices } from '@ledgerlens/core/register-invoices';
import { readOpeningBalances } from '@ledgerlens/core/trial-balance';
import { PdfPasswordError, pdfOpens, pdfPageRows, pdfTextRows } from '@ledgerlens/core/statement-pdf';
import { clientFilePasswords, findPdfPassword, LOCKED_PDF, rememberFilePassword, unlockedPdf } from '@ledgerlens/server/file-passwords';
import { businessNameMatches, clientNameMatches } from '@ledgerlens/core/extraction/bill';
import { companyProfile, isPartyMaster, type CompanyProfile } from '@ledgerlens/core/master-sheets';
import { and, auditLog, clientDocuments, clients, eq, inArray, isNotNull, sql, transactions, withFirm } from '@ledgerlens/db';
import { readOnce } from './read-once';
import { readZipEntry } from './zip-entry';
import { ownGstin, pdfInvoices, setGstinIfBlank, TALLY_READ, tallyDocType } from './tally';
import { captionOfDocument } from './caption';
import { proofInLedger } from './evidence';
import { bumpUsage, enqueue, firmKeys, getObject, keys, logger, publish, putObject } from '@ledgerlens/server';

/** Sure enough to file without a person looking. */
export const SURE = 0.75;
/** Enough for a document that is only filed / matched / reconciled (no entry is made from it). */
export const FAIR = 0.5;
/** Strong-edge pixels per thousand below which a photo is too blurred to read (sharp text scores 7+). */
export const BLURRED = 1.5;
/** Values without which an entry cannot be made: unreadable → Recheck. */
const CRITICAL_VALUES = new Set(['total', 'amount', 'date', 'taxable_value', 'tax']);

/** Text sharpness of a photo: share (per 1000) of pixels with a strong Laplacian response at 1000 px width. */
/** Sharp-edge density per 1000 pixels at 1000 px width; null for an image too small to judge (a thumbnail / icon). */
export async function edgeDensity(buf: Buffer): Promise<number | null> {
  const meta = await sharp(buf).metadata();
  if ((meta.width ?? 0) < 300 || (meta.height ?? 0) < 300) return null;
  const { data, info } = await sharp(buf).grayscale().resize({ width: 1000 }).raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height;
  let strong = 0;
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const i = y * W + x;
    if (Math.abs(4 * data[i]! - data[i - 1]! - data[i + 1]! - data[i - W]! - data[i + W]!) > 60) strong++;
  }
  return (strong / Math.max(1, (W - 2) * (H - 2))) * 1000;
}
const MAX_ZIP_FILES = 500;
export const MAX_ZIP_UNPACKED = 200 * 1024 * 1024; // all files in one ZIP, unpacked: guards against ZIP bombs
const MAX_UPLOAD = 100 * 1024 * 1024; // as the upload page allows
const MAX_AI_FILE = 20 * 1024 * 1024; // larger PDFs / photos are sorted from their text or name

type Doc = typeof clientDocuments.$inferSelect;
export type Outcome = { status: 'sorted' | 'needs_check' | 'cant_read' | 'unpacked' | 'skipped'; reason?: string | null };

const ext = (name: string) => path.extname(name).slice(1).toLowerCase();
const MIME: Record<string, string> = {
  pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif',
  heic: 'image/heic', heif: 'image/heif', csv: 'text/csv', txt: 'text/plain', xml: 'application/xml', json: 'application/json',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', xls: 'application/vnd.ms-excel',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', doc: 'application/msword', zip: 'application/zip',
};
export const mimeOf = (name: string, given?: string | null) => (given && given !== 'application/octet-stream' ? given : (MIME[ext(name)] ?? 'application/octet-stream'));

/** Text files may be UTF-16 (Tally XML exports): decode by the byte-order mark. */
function decodeText(buf: Buffer): string {
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le');
  if (buf[0] === 0xfe && buf[1] === 0xff) return Buffer.from(buf.subarray(2)).swap16().toString('utf16le');
  return buf.toString('utf8').replace(/^\uFEFF/, '');
}

async function excelText(buf: Buffer): Promise<string> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as unknown as ArrayBuffer);
  const out: string[] = [];
  wb.eachSheet((ws) => {
    if (out.length > 400) return;
    out.push(`# Sheet: ${ws.name}`);
    ws.eachRow({ includeEmpty: false }, (row) => {
      if (out.length > 400) return;
      const cells = (row.values as unknown[]).slice(1).map((v) => {
        if (v == null) return '';
        if (v instanceof Date) return v.toISOString().slice(0, 10);
        if (typeof v === 'object') {
          const o = v as { text?: unknown; result?: unknown; richText?: { text: string }[] };
          if (o.richText) return o.richText.map((r) => r.text).join('');
          return String(o.text ?? o.result ?? '');
        }
        return String(v);
      });
      out.push(cells.join(' | '));
    });
  });
  return out.join('\n');
}

async function docxText(buf: Buffer): Promise<string> {
  const zip = await JSZip.loadAsync(buf);
  const xml = await zip.file('word/document.xml')?.async('string');
  if (xml == null) throw new Error('not a Word document');
  return xml.replace(/<\/w:p>/g, '\n').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\n{3,}/g, '\n\n');
}

/** Can't read, with the reason in plain words. */
class CantRead extends Error {}

/** What the sorter is given for this file, or CantRead. */
export async function readableInput(fileName: string, mime: string, buf: Buffer): Promise<DocSortInput> {
  const e = ext(fileName);
  if (!buf.length) throw new CantRead('The file is empty');
  if (mime === 'application/pdf' || e === 'pdf') {
    let text: string;
    try {
      text = (await pdfTextRows(buf)).text;
    } catch (err) {
      if (err instanceof PdfPasswordError) throw new CantRead(`${LOCKED_PDF}: send its password in the client's WhatsApp group ("password …"), or upload a copy without it`);
      throw new CantRead('The PDF is damaged and cannot be opened');
    }
    if (buf.length <= MAX_AI_FILE) return { fileName, file: buf, mime: 'application/pdf' };
    if (text.trim().length > 50) return { fileName, text };
    throw new CantRead('PDF is too large to read (over 20 MB) and has no text');
  }
  if (/^image\/(jpeg|png|webp|gif)$/.test(mime) || ['jpg', 'jpeg', 'png', 'webp', 'gif'].includes(e)) {
    try {
      // Re-encode: checks the picture opens and keeps it small enough to read.
      const jpg = await sharp(buf, { failOn: 'error' }).rotate().resize({ width: 2000, height: 2000, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
      return { fileName, file: jpg, mime: 'image/jpeg' };
    } catch {
      throw new CantRead('The photo is damaged and cannot be opened');
    }
  }
  if (['heic', 'heif'].includes(e) || /heic|heif/.test(mime)) {
    try {
      const jpg = await sharp(buf).rotate().resize({ width: 2000, height: 2000, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
      return { fileName, file: jpg, mime: 'image/jpeg' };
    } catch {
      throw new CantRead('iPhone photo (HEIC) could not be opened: send it as JPG');
    }
  }
  if (e === 'xlsx' || e === 'xlsm' || mime.includes('spreadsheetml')) {
    let text: string;
    try {
      text = await excelText(buf);
    } catch {
      throw new CantRead('The Excel file is damaged or password-protected');
    }
    // Only sheet names, not one filled cell: nothing to sort or enter.
    if (!text.split('\n').some((l) => !l.startsWith('# Sheet:') && l.replace(/\|/g, '').trim())) throw new CantRead('The Excel file has no data (every sheet is empty)');
    return { fileName, text };
  }
  if (e === 'xls') throw new CantRead('Old Excel format (.xls): open it in Excel and save as .xlsx');
  if (e === 'docx' || mime.includes('wordprocessingml')) {
    try {
      return { fileName, text: await docxText(buf) };
    } catch {
      throw new CantRead('The Word file is damaged or password-protected');
    }
  }
  if (e === 'doc') throw new CantRead('Old Word format (.doc): open it in Word and save as .docx or PDF');
  if (['csv', 'txt', 'xml', 'json', 'tsv'].includes(e) || mime.startsWith('text/') || mime.endsWith('/xml') || mime.endsWith('/json')) {
    const text = decodeText(buf);
    if (!text.trim()) throw new CantRead('The file is empty');
    return { fileName, text };
  }
  throw new CantRead(`Unknown file format${e ? ` (.${e})` : ''}: cannot be read`);
}

/** Sorter bound to the firm's own key; no key → keyword guess (always shown for a check). */
const sorters = new Map<string, DocumentSorter>();
async function sorterFor(firmId: string): Promise<{ sorter: DocumentSorter; ai: boolean }> {
  if ((process.env.EXTRACTOR ?? 'mock') === 'mock') return { sorter: new MockDocumentSorter(), ai: true };
  const { anthropicKey } = await withFirm(firmId, (tx) => firmKeys(tx, firmId));
  if (!anthropicKey) return { sorter: new MockDocumentSorter(), ai: false };
  let s = sorters.get(anthropicKey);
  if (!s) {
    s = new AnthropicDocumentSorter(anthropicKey, process.env.ANTHROPIC_MODEL_PRIMARY ?? 'claude-haiku-5-5');
    if (sorters.size > 200) sorters.clear();
    sorters.set(anthropicKey, s);
  }
  return { sorter: s, ai: true };
}

/** Does the sheet carry the columns of this type (read by the same reader that will enter it)? */
async function columnsConfirm(type: string, buf: Buffer, fileName: string): Promise<boolean> {
  try {
    const sheets = await readSheets(buf, fileName);
    const any = (f: (rows: string[][]) => boolean) => sheets.some((sh) => f(sh.rows));
    const head = (rows: string[][]) => rows.slice(0, 25).map((r) => r.join(' | ').toLowerCase());
    switch (type) {
      case 'bank_statement': return any((rows) => head(rows).some((h) => /date/.test(h) && /(debit|withdrawal|dr)\b/.test(h) && /(credit|deposit|cr)\b/.test(h) && /balance/.test(h)));
      case 'cash_book': return any((rows) => readCashBook(rows).rows.length > 0);
      case 'customer_payments': case 'supplier_payments': case 'advances': return any((rows) => readPaymentRecords(rows, type).records.length > 0);
      case 'sales_register': case 'purchase_register': return any((rows) => registerInvoices(rows, type === 'sales_register' ? 'sales' : 'purchase', { name: '' }).invoices.length > 0);
      case 'trial_balance': case 'opening_balances': case 'debtors_outstanding': case 'creditors_outstanding': return any((rows) => readOpeningBalances(rows).rows.length > 0);
      default: return false;
    }
  } catch { return false; }
}

/** "Sales", "sale list Oct" / "Purchase reg": which list a sheet's name, a caption or a file name says; null when neither, both, or not invoices. */
function sideSaid(words: string | null | undefined): 'sales' | 'purchase' | null {
  const t = (words ?? '').toLowerCase().replace(/[^a-z]+/g, ' ');
  if (/\b(orders?|returns?|quotations?|quotes?|estimates?|proforma|targets?|collections?|receipts?|payments?|commission)\b/.test(t)) return null;
  const sales = /\b(sales?|outward)\b/.test(t), purchase = /\b(purchases?|inward)\b/.test(t);
  return sales === purchase ? null : sales ? 'sales' : 'purchase';
}

/** A sales or purchase register told by its columns: invoice rows the register reader reads, and a party heading that
 * says which side (customer / buyer → sales; supplier / vendor / seller → purchases). When the heading only says "Name",
 * the sheet's own name says it, then the caption, then the file's name. null when unsure. */
async function registerByColumns(buf: Buffer, fileName: string, caption?: string | null): Promise<'sales_register' | 'purchase_register' | null> {
  try {
    const sheets = await readSheets(buf, fileName);
    const typeOf = (kind: 'sales' | 'purchase') => (kind === 'sales' ? 'sales_register' : 'purchase_register');
    const unsaid: typeof sheets = [];
    for (const sh of sheets) {
      const head = sh.rows.slice(0, 25).map((r) => r.join(' | ').toLowerCase()).join(' \n ');
      const customer = /\b(customer|buyer|billed to)\b/.test(head), supplier = /\b(supplier|vendor|seller)\b/.test(head);
      if (!customer && !supplier) unsaid.push(sh);
      if (customer === supplier) continue;
      const kind = customer ? 'sales' : 'purchase';
      if (registerInvoices(sh.rows, kind, { name: '' }).invoices.length >= 2) return typeOf(kind);
    }
    const said = sideSaid(caption) ?? sideSaid(fileName.replace(/\.[a-z]+$/i, ''));
    const kinds = new Set(unsaid.flatMap((sh) => {
      const kind = sideSaid(sh.name) ?? said;
      return kind && registerInvoices(sh.rows, kind, { name: '' }).invoices.length >= 2 ? [kind] : [];
    }));
    // A sales sheet and a purchase sheet in one file: the caption picks; nothing said, nothing is picked.
    if (kinds.size === 1) return typeOf([...kinds][0]!);
    if (said && kinds.has(said)) return typeOf(said);
  } catch { /* not a sheet we can read */ }
  return null;
}

async function setDoc(firmId: string, id: string, set: Partial<typeof clientDocuments.$inferInsert>) {
  await withFirm(firmId, (tx) => tx.update(clientDocuments).set(set).where(eq(clientDocuments.id, id)));
}

/** How many ZIPs / split PDFs a file came out of (a ZIP inside a ZIP inside…). */
async function depthOf(firmId: string, doc: Doc): Promise<number> {
  let n = 0;
  for (let id = doc.parentId; id && n < 10; n++) {
    const [p] = await withFirm(firmId, (tx) => tx.select({ parentId: clientDocuments.parentId }).from(clientDocuments).where(eq(clientDocuments.id, id!)));
    id = p?.parentId ?? null;
  }
  return n;
}

const PDF_MODULE = '@ledgerlens/modules/tools/server/services/tools/PDFService';
interface PdfTools { PDFService: { split(bytes: Buffer, groups: number[][]): Promise<Buffer[]> } }

/** A PDF of different papers: each paper becomes its own document and is worked like any upload. The PDF itself is kept. */
async function splitMixedPdf(firmId: string, doc: Doc, buf: Buffer, parts: DocPart[]): Promise<Outcome> {
  const { PDFService } = (await import(PDF_MODULE)) as PdfTools;
  const files = await PDFService.split(buf, parts.map((p) => Array.from({ length: p.to - p.from + 1 }, (_, i) => p.from + i)));
  const base = doc.fileName.replace(/\.pdf$/i, '');
  const rows: (typeof clientDocuments.$inferInsert)[] = [];
  for (const [i, body] of files.entries()) {
    const p = parts[i]!, id = randomUUID();
    const fileName = `${docTypeLabel(p.docType).replace(/[\\/]/g, '-')} - ${p.from === p.to ? `page ${p.from}` : `pages ${p.from}-${p.to}`} of ${base}.pdf`;
    const key = keys.document(firmId, doc.clientId, id, fileName);
    await putObject(key, body, 'application/pdf');
    rows.push({ id, firmId, clientId: doc.clientId, parentId: doc.id, fileName, mime: 'application/pdf', bytes: body.length, fileKey: key, sha256: createHash('sha256').update(body).digest('hex'), status: 'uploaded', uploadedBy: doc.uploadedBy, description: doc.description, captureId: doc.captureId });
  }
  const what = parts.map((p) => `${docTypeLabel(p.docType)} (${p.from === p.to ? `page ${p.from}` : `pages ${p.from}-${p.to}`})`).join(', ');
  // The papers and the "done" mark are saved together: a retry never splits it twice.
  await withFirm(firmId, async (tx) => {
    await tx.insert(clientDocuments).values(rows);
    await tx.update(clientDocuments).set({
      status: 'sorted', docType: 'zip_folder', typeSource: 'ai', confidence: 1, reason: null, summary: `${parts.length} papers taken out of this PDF: ${what}`,
      result: { filed: 'reference', note: `PDF with ${parts.length} different papers, each worked as its own document: ${what}` },
    }).where(eq(clientDocuments.id, doc.id));
  });
  for (const r of rows) await enqueue('document-sort', { firmId, documentId: r.id! }, { jobId: `doc-${r.id}`, attempts: 3, backoff: { type: 'exponential', delay: 10_000 } });
  logger.info({ firmId, documentId: doc.id, papers: parts.length }, 'document: mixed PDF split');
  return { status: 'unpacked' };
}

async function unpackZip(firmId: string, doc: Doc, buf: Buffer): Promise<Outcome> {
  if ((await depthOf(firmId, doc)) >= 4) return { status: 'cant_read', reason: 'Too many ZIP folders inside one another: upload the files in it directly' };
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buf);
  } catch {
    return { status: 'cant_read', reason: 'The ZIP file is damaged or password-protected' };
  }
  const entries = Object.values(zip.files).filter((f) => !f.dir && !/(^|\/)(__MACOSX|\.DS_Store|Thumbs\.db)/.test(f.name) && !path.basename(f.name).startsWith('.'));
  if (!entries.length) return { status: 'cant_read', reason: 'The ZIP folder is empty' };
  const take = entries.slice(0, MAX_ZIP_FILES);
  const children: string[] = [];
  const left: string[] = [];
  let total = 0;
  for (const [i, f] of take.entries()) {
    // Each file unpacked only up to the upload limit and what the ZIP may still hold: a ZIP bomb stops there.
    const read = await readZipEntry(f, Math.min(MAX_UPLOAD, MAX_ZIP_UNPACKED - total));
    if ('tooBig' in read) {
      if (MAX_ZIP_UNPACKED - total <= MAX_UPLOAD) {
        left.push(`${take.length - i} file(s) not taken out: the ZIP is larger than ${MAX_ZIP_UNPACKED / 1048576} MB unpacked — upload them in another ZIP`);
        break;
      }
      left.push(`${path.basename(f.name)} is larger than ${MAX_UPLOAD / 1048576} MB`);
      continue;
    }
    if ('damaged' in read) {
      left.push(`${path.basename(f.name)} is damaged in the ZIP`);
      continue;
    }
    const body = read.body;
    total += body.length;
    const id = randomUUID();
    const name = path.basename(f.name);
    const key = keys.document(firmId, doc.clientId, id, name);
    await putObject(key, body, mimeOf(name));
    await withFirm(firmId, (tx) =>
      tx.insert(clientDocuments).values({
        id, firmId, clientId: doc.clientId, parentId: doc.id, fileName: name, mime: mimeOf(name), bytes: body.length, fileKey: key,
        sha256: createHash('sha256').update(body).digest('hex'), status: 'uploaded', uploadedBy: doc.uploadedBy,
      }),
    );
    children.push(id);
  }
  for (const id of children) await enqueue('document-sort', { firmId, documentId: id }, { jobId: `doc-${id}`, attempts: 3, backoff: { type: 'exponential', delay: 10_000 } });
  const more = entries.length - take.length;
  if (more > 0) left.push(`${more} more left inside: upload them separately`);
  if (!children.length) return { status: 'cant_read', reason: `No file could be taken out of the ZIP: ${left.join('; ')}` };
  const n = children.length;
  await setDoc(firmId, doc.id, {
    status: 'sorted', docType: 'zip_folder', typeSource: 'ai', confidence: 1,
    summary: `${n} file${n === 1 ? '' : 's'} taken out of the ZIP${left.length ? ` (${left.join('; ')})` : ''}`,
    reason: null,
    // The folder itself is done once unpacked: each file in it is worked as its own document.
    result: { filed: 'reference', note: `ZIP unpacked: ${n} file(s), each worked as its own document${left.length ? `; ${left.join('; ')}` : ''}` },
  });
  return { status: 'unpacked' };
}

/**
 * The client's own company profile gives its GSTIN when the client has none yet (a person's GSTIN is never replaced).
 * Invoices held only because their side could not be told (seller or buyer?) are then entered again: with a saved
 * read that costs nothing.
 */
async function useCompanyProfile(firmId: string, doc: Doc, p: CompanyProfile): Promise<string> {
  const what = `Company profile of ${p.name} (GSTIN ${p.gstin})`;
  const [client] = await withFirm(firmId, (tx) => tx.select({ name: clients.name, gstin: clients.gstin }).from(clients).where(eq(clients.id, doc.clientId)));
  if (!client || !clientNameMatches(p.name, client.name)) return `${what}: not this client's profile — kept for reference`;
  if (client.gstin) return client.gstin.toUpperCase() === p.gstin ? `${what}: kept for reference` : `${what}: the client's GSTIN on record is ${client.gstin} — kept for reference, not changed`;
  const held = await withFirm(firmId, async (tx) => {
    await tx.update(clients).set({ gstin: p.gstin }).where(eq(clients.id, doc.clientId));
    await tx.insert(auditLog).values({ firmId, actorUserId: null, action: 'client.gstin_from_profile', entity: 'client', entityId: doc.clientId, meta: { gstin: p.gstin, documentId: doc.id } });
    return tx.selectDistinct({ id: transactions.documentId }).from(transactions)
      .where(and(eq(transactions.clientId, doc.clientId), eq(transactions.reviewState, 'needs_review'), sql`${transactions.validationFlags} @> array['INVOICE_SIDE_UNCLEAR']::text[]`, isNotNull(transactions.documentId)));
  });
  for (const h of held) await enqueue('document-sort', { firmId, documentId: h.id!, enter: true }, { jobId: `doc-${h.id}-side-${Date.now()}` });
  logger.info({ firmId, clientId: doc.clientId, gstin: p.gstin, reentered: held.length }, 'document: client GSTIN taken from its company profile');
  return `${what}: the client's GSTIN was set from it${held.length ? ` · ${held.length} held invoice file(s) entered again` : ''}`;
}

async function fromMixedPdf(firmId: string, doc: Doc): Promise<boolean> {
  if (!doc.parentId) return false;
  const [p] = await withFirm(firmId, (tx) => tx.select({ fileName: clientDocuments.fileName }).from(clientDocuments).where(eq(clientDocuments.id, doc.parentId!)));
  return !!p && /\.pdf$/i.test(p.fileName);
}

/** Sorted, but its entry step never finished (no result yet): a retried job resumes there, without sorting again. */
export async function sortedNotEntered(firmId: string, documentId: string): Promise<boolean> {
  const [d] = await withFirm(firmId, (tx) => tx.select({ status: clientDocuments.status, result: clientDocuments.result, statementId: clientDocuments.statementId }).from(clientDocuments).where(eq(clientDocuments.id, documentId)));
  return !!d && d.status === 'sorted' && d.result == null && d.statementId == null;
}

/** Sorts one document. Safe to run again (a retry or "Try again" starts it over). */
export async function sortDocument(firmId: string, documentId: string, deps: { sorter?: DocumentSorter } = {}): Promise<Outcome> {
  const [doc] = await withFirm(firmId, (tx) =>
    tx.update(clientDocuments).set({ status: 'reading', reason: null })
      .where(and(eq(clientDocuments.id, documentId), inArray(clientDocuments.status, ['uploaded', 'reading'])))
      .returning(),
  );
  if (!doc) return { status: 'skipped' };
  const done = async (o: Outcome) => {
    await publish(firmId, { type: 'document', clientId: doc.clientId, documentId, status: o.status === 'unpacked' ? 'sorted' : o.status });
    return o;
  };

  let buf: Buffer;
  try {
    buf = await getObject(doc.fileKey);
  } catch (e) {
    logger.warn({ firmId, documentId, err: (e as Error).message }, 'document: file missing');
    await setDoc(firmId, documentId, { status: 'cant_read', reason: 'The uploaded file is missing: upload it again' });
    return done({ status: 'cant_read' });
  }

  // Larger than any upload may be (a file put in storage another way): never loaded into a reader, kept with the reason.
  if (buf.length > MAX_UPLOAD) {
    const reason = `The file is larger than ${MAX_UPLOAD / 1048576} MB — upload a smaller copy or split it`;
    await setDoc(firmId, documentId, { status: 'cant_read', reason });
    return done({ status: 'cant_read', reason });
  }

  const mime = mimeOf(doc.fileName, doc.mime);
  if (ext(doc.fileName) === 'zip' || mime === 'application/zip' || mime === 'application/x-zip-compressed') {
    const o = await unpackZip(firmId, doc, buf);
    if (o.status === 'cant_read') await setDoc(firmId, documentId, { status: 'cant_read', reason: o.reason ?? null, docType: 'zip_folder' });
    return done(o);
  }

  // Readability first, before any type is asked for: a photo too blurred to read goes to Recheck straight away.
  if (/^image\//.test(mime)) {
    const sharpness = await edgeDensity(buf).catch(() => null);
    if (sharpness != null && sharpness < BLURRED) {
      await setDoc(firmId, documentId, { status: 'cant_read', reason: 'Recheck: the photo is too blurred to read — send a clearer photo', docType: guessDocType(doc.fileName).docType === 'other' ? null : guessDocType(doc.fileName).docType, typeSource: 'guess' });
      return done({ status: 'cant_read', reason: 'blurred' });
    }
  }

  // A locked PDF: opened with a password this client gave before; the unlocked copy is the one read from here on.
  if ((mime === 'application/pdf' || ext(doc.fileName) === 'pdf') && !(await pdfOpens(buf).catch(() => true))) {
    const password = await findPdfPassword(buf, await withFirm(firmId, (tx) => clientFilePasswords(tx, doc.clientId)));
    const open = password ? await unlockedPdf(buf, password) : null;
    if (password && open) {
      buf = open;
      await putObject(doc.fileKey, buf, 'application/pdf');
      doc.sha256 = createHash('sha256').update(buf).digest('hex');
      await setDoc(firmId, documentId, { sha256: doc.sha256, bytes: buf.length });
      await withFirm(firmId, (tx) => rememberFilePassword(tx, doc.clientId, [password]));
    }
  }

  let input: DocSortInput;
  try {
    input = await readableInput(doc.fileName, mime, buf);
  } catch (e) {
    if (!(e instanceof CantRead)) throw e;
    await setDoc(firmId, documentId, { status: 'cant_read', reason: e.message, docType: guessDocType(doc.fileName).docType === 'other' ? null : guessDocType(doc.fileName).docType, typeSource: 'guess' });
    return done({ status: 'cant_read', reason: e.message });
  }

  // The client's answers sheet (File / Bill no + Action columns) is known by its columns, not by asking the AI.
  if (/\.(xlsx|xls|csv)$/i.test(doc.fileName) || /spreadsheet|excel|csv/.test(mime)) {
    // At least one row must carry a real answer (approve / correct / ignore / explain): a GST portal export also has
    // "Invoice Number" + "Status" columns, but its status ("No Action", "Accepted"…) is not an answer.
    const answers = await readSheets(buf, doc.fileName).then((sh) => sh.some((x) => readClarifications(x.rows).rows.some((r) => r.action != null))).catch(() => false);
    if (answers) {
      await setDoc(firmId, documentId, { status: 'sorted', docType: 'client_clarifications', typeSource: 'guess', confidence: 1, summary: 'Client clarifications: answers to held documents and bank entries', reason: null });
      return done({ status: 'sorted' });
    }
  }

  // Master sheets (a company profile, a customer / supplier master) are told by their columns too: kept as reference.
  if (/\.(xlsx|xls|csv)$/i.test(doc.fileName) || /spreadsheet|excel|csv/.test(mime)) {
    const master = await readSheets(buf, doc.fileName).then((sh) => ({ profile: companyProfile(sh), parties: isPartyMaster(sh) })).catch(() => null);
    if (master?.profile) {
      const summary = await useCompanyProfile(firmId, doc, master.profile);
      await setDoc(firmId, documentId, { status: 'sorted', docType: 'other', typeSource: 'guess', confidence: 1, summary, reason: null, party: master.profile.name });
      return done({ status: 'sorted' });
    }
    if (master?.parties) {
      await setDoc(firmId, documentId, { status: 'sorted', docType: 'other', typeSource: 'guess', confidence: 1, summary: 'Customer / supplier master list (names and GSTINs): kept for reference', reason: null });
      return done({ status: 'sorted' });
    }
    // A sales / purchase register is told by its columns alone (the register reader reads its invoice rows and the
    // party heading says customer or supplier): no AI needed. A register only reconciles, it never posts.
    // Only when the file's own name names no other kind ("Opening balances…", "Payments & receipts…" stay theirs).
    const byName = guessDocType(doc.fileName).docType;
    // "Purchase reg Oct-Nov", "sales nov": a name that says sales / purchase fits a list of them; the columns decide.
    const register = ['other', 'sales_register', 'purchase_register', 'sales_invoice', 'purchase_bill'].includes(byName) ? await registerByColumns(buf, doc.fileName, (await captionOfDocument(firmId, doc))?.caption) : null;
    if (register) {
      await setDoc(firmId, documentId, { status: 'sorted', docType: register, typeSource: 'guess', confidence: FAIR, summary: `${register === 'sales_register' ? 'Sales' : 'Purchase'} register (read by its columns)`, reason: null });
      return done({ status: 'sorted' });
    }
  }

  // A GST portal JSON is told by its own fields (GSTR-1 "fp" + b2b…, GSTR-2B "docdata"): sorted without the AI.
  if (/\.json$/i.test(doc.fileName) || /json/.test(mime)) {
    const gst = parseGstJson(buf.toString('utf8'));
    if (gst) {
      await setDoc(firmId, documentId, { status: 'sorted', docType: gst.form === 'GSTR-2B' ? 'gst_2b' : 'gst_return', typeSource: 'guess', confidence: 1, period: gst.period || null, summary: `${gst.form} ${gst.period} from the GST portal (JSON): ${gst.invoices.length} invoice / note row(s)`, reason: null });
      return done({ status: 'sorted' });
    }
  }

  const [client] = await withFirm(firmId, (tx) => tx.select({ name: clients.name, gstin: clients.gstin }).from(clients).where(eq(clients.id, doc.clientId)));
  // Invoices printed by Tally carry their own text: what they are (the client's sales, or its purchases) is read from
  // them, however many there are, without the AI. A file that reads so only in part goes to the sorter as before.
  if (mime === 'application/pdf' && client) {
    const got = await pdfInvoices(buf, mime);
    const inv = got?.tally?.invoices ?? [];
    const type = inv.length && got!.tally!.unread.length <= got!.pages * 0.1 ? tallyDocType(inv, client) : null;
    if (type) {
      const g = client.gstin ? null : ownGstin(inv, client.name);
      if (g) await setGstinIfBlank(firmId, doc.clientId, g, documentId);
      const dates = inv.map((i) => i.invoice_date).filter(Boolean);
      const parties = [...new Set(inv.map((i) => (type === 'sales_invoice' ? i.buyer_name : i.seller_name)))];
      const person = doc.typeSource === 'person' && !!doc.docType;
      await setDoc(firmId, documentId, {
        status: 'sorted', docType: person ? doc.docType : type, typeSource: person ? 'person' : 'guess', confidence: 1, reason: null, modelUsed: TALLY_READ,
        period: dates.length ? (dates.length > 1 ? `${dates[0]} to ${dates.at(-1)}` : dates[0]!) : null, party: parties.length === 1 ? parties[0]! : null,
        summary: `${inv.length} ${type === 'sales_invoice' ? 'sales invoice' : 'purchase bill'}${inv.length === 1 ? '' : 's'} (${inv[0]!.invoice_no}${inv.length > 1 ? ` to ${inv.at(-1)!.invoice_no}` : ''})`,
      });
      return done({ status: 'sorted' });
    }
  }
  // A file sent on WhatsApp: its caption is read first and goes with the file as context.
  input = { ...input, client: client ?? null, caption: (await captionOfDocument(firmId, doc))?.caption || null };
  const { sorter, ai } = deps.sorter ? { sorter: deps.sorter, ai: true } : await sorterFor(firmId);
  let r: DocSortResult;
  try {
    // A file already sorted by the AI (a retry, a restart, the same file again under another name) is not paid for twice.
    r = ai ? await readOnce({ firmId, clientId: doc.clientId, sha256: doc.sha256, kind: 'sort' }, () => sorter.sort(input)) : await sorter.sort(input);
  } catch (e) {
    const msg = (e as Error).message ?? '';
    // A key / billing problem is the firm's to fix, not the file's: keep it for a check with a guessed type.
    if (/\b401\b|authentication|credit balance|billing/i.test(msg)) {
      const g = guessDocType(doc.fileName, 'text' in input ? input.text : '');
      await setDoc(firmId, documentId, { status: 'needs_check', docType: g.docType, typeSource: 'guess', confidence: g.confidence, reason: 'The AI key did not work (Settings → API keys): type guessed from the file name' });
      return done({ status: 'needs_check' });
    }
    if (/\b400\b/.test(msg)) {
      await setDoc(firmId, documentId, { status: 'cant_read', reason: 'The file could not be read by the AI (damaged or unsupported content)' });
      return done({ status: 'cant_read' });
    }
    await setDoc(firmId, documentId, { status: 'uploaded' }); // transient: BullMQ retries
    throw e;
  }
  if (r.costMicroUsd) await withFirm(firmId, (tx) => bumpUsage(tx, firmId, { haiku: 1, costMicroUsd: r.costMicroUsd }, { documentId }));
  // Answers sheets are told by their columns (above), never by the AI's guess: a master list is not an answers sheet.
  if (r.docType === 'client_clarifications') r.docType = guessDocType(doc.fileName).docType;

  const base = { docType: r.docType, confidence: r.confidence, period: r.period || null, party: r.party || null, summary: r.summary || null, modelUsed: r.model, typeSource: ai ? 'ai' : 'guess' };
  if (doc.typeSource === 'person' && doc.docType && r.readable) {
    // A person already named the type: keep it; the read only adds period / party / summary.
    await setDoc(firmId, documentId, { ...base, docType: doc.docType, typeSource: 'person', confidence: 1, status: 'sorted', reason: null });
    return done({ status: 'sorted' });
  }
  if (!r.readable) {
    await setDoc(firmId, documentId, { ...base, status: 'cant_read', reason: `Recheck: ${r.unreadableReason || 'the content cannot be made out'} — send a clearer copy` });
    return done({ status: 'cant_read' });
  }
  // Papers of different kinds in one PDF: each is worked on its own (one already taken out of such a PDF is not split again).
  if (ai && 'file' in input && input.mime === 'application/pdf' && (r.parts?.length ?? 0) > 1 && !(await fromMixedPdf(firmId, doc))) {
    const pages = (await pdfPageRows(new Uint8Array(buf))).length;
    const parts = mixedParts(r.parts, pages);
    if (parts === 'unclear') {
      await setDoc(firmId, documentId, { ...base, status: 'needs_check', reason: 'This PDF holds papers of different kinds and the pages of each could not be told apart: split it and upload each paper' });
      return done({ status: 'needs_check' });
    }
    if (parts) return done(await splitMixedPdf(firmId, doc, buf, parts));
  }
  // Readable, but a value the entry needs is under a stain / cut off: only that part is asked for again (Recheck).
  const lost = (r.unreadableParts ?? []).filter((p) => CRITICAL_VALUES.has(p));
  if (lost.length && ['post', 'payment', 'tax_payment', 'cash', 'bank', 'payroll'].includes(docPurpose(r.docType))) {
    await setDoc(firmId, documentId, { ...base, status: 'cant_read', reason: `Recheck: the ${lost.join(', ')} cannot be read — send a clearer copy of that part` });
    return done({ status: 'cant_read' });
  }
  if (!ai) {
    await setDoc(firmId, documentId, { ...base, status: 'needs_check', reason: 'No AI key (Settings → API keys): type guessed from the file name' });
    return done({ status: 'needs_check' });
  }
  const flipped = mirroredType(r.docType, r.party, client?.name, businessNameMatches);
  if (flipped) {
    // e.g. a "sales invoice" whose customer is the client itself: it is the client's purchase bill. The document itself
    // says so (made out to the client), so it is corrected without asking; the entry checks still run on it.
    const sure = r.confidence >= SURE;
    await setDoc(firmId, documentId, { ...base, docType: flipped, party: null, status: sure ? 'sorted' : 'needs_check', reason: sure ? null : `Made out to ${client!.name} itself, so sorted as ${docTypeLabel(flipped).toLowerCase()}: confirm it` });
    return done({ status: sure ? 'sorted' : 'needs_check' });
  }
  // A document that is only kept, matched or reconciled makes no entry, so a fair read of its type is enough; only a
  // document that would post (or move openings) waits for a person when the type is unsure.
  // Salary / attendance sheets are 'reference' by purpose but feed the payroll voucher, so they need the same sure read.
  const posts = ['post', 'payment', 'tax_payment', 'cash', 'bank', 'opening', 'outstanding', 'loan', 'payroll', 'schedule'].includes(docPurpose(r.docType));
  // A spreadsheet the AI calls 'Other' that one register reader reads in full is that register: the columns decide,
  // and the party column's heading (customer / supplier) tells sales from purchases. Two possible kinds: left alone.
  if (r.docType === 'other' && /\.(xlsx|xls|csv)$/i.test(doc.fileName)) {
    const kind = await registerByColumns(buf, doc.fileName, input.caption);
    if (kind) {
      await setDoc(firmId, documentId, { ...base, docType: kind, typeSource: 'guess', confidence: Math.max(r.confidence, FAIR), status: 'sorted', reason: null });
      return done({ status: 'sorted' });
    }
  }
  // A last year's Profit & Loss statement read (unsure) as a trial balance: its own words say what it is. A P&L moves no
  // opening (its result is in the opening capital / reserves): kept for reference, never posted.
  const pnl = (t: string) => /\bprofit\s*(&|and)\s*loss\b|\bp\s*&\s*l\b|income\s*(&|and)\s*expenditure/i.test(t);
  if (r.docType === 'trial_balance' && r.confidence < SURE && (pnl(r.summary ?? '') || pnl(doc.fileName)) && !/trial\s*balance|\btb\b/i.test(`${r.summary ?? ''} ${doc.fileName}`)) {
    await setDoc(firmId, documentId, { ...base, docType: 'other', typeSource: 'guess', status: 'sorted', reason: null, summary: `${r.summary ?? 'Profit & Loss statement'} — kept for reference (its result is in the opening balances)` });
    return done({ status: 'sorted' });
  }
  // A spreadsheet the type's own column reader can read is that type: the columns confirm what the AI was unsure of.
  if (r.confidence < (posts ? SURE : FAIR) && r.confidence >= FAIR - 0.2 && /\.(xlsx|xls|csv)$/i.test(doc.fileName) && (await columnsConfirm(r.docType, buf, doc.fileName))) {
    await setDoc(firmId, documentId, { ...base, status: 'sorted', reason: null });
    return done({ status: 'sorted' });
  }
  // Unsure of the type, but it proves a payment the Ledger already has: there is nothing for a person to decide.
  if (r.confidence < SURE && r.confidence >= FAIR && docPurpose(r.docType) === 'payment' && (await proofInLedger(firmId, { ...doc, docType: r.docType, party: r.party, period: r.period, summary: r.summary }))) {
    await setDoc(firmId, documentId, { ...base, status: 'sorted', reason: null });
    return done({ status: 'sorted' });
  }
  // A readable document that is clearly none of the known kinds is kept as 'Other' with a note saying so (never dropped,
  // never sent to a person only for being unfamiliar); only an unsure read of the type waits for a person.
  if (r.confidence < (posts ? SURE : FAIR)) {
    await setDoc(firmId, documentId, { ...base, status: 'needs_check', reason: r.docType === 'other' ? 'Not sure what kind of document this is: pick its type' : `Not sure whether this is ${docTypeLabel(r.docType).toLowerCase()}: confirm the type` });
    return done({ status: 'needs_check' });
  }
  await setDoc(firmId, documentId, { ...base, status: 'sorted', reason: null });
  return done({ status: 'sorted' });
}
