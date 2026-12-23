import { randomUUID } from 'node:crypto';
import path from 'node:path';
import JSZip from 'jszip';
import sharp from 'sharp';
import { phashFromGray, sha256Hex } from '@ledgerlens/core';
import { documentClass, isStatementCaption, isStatementFileName, type WaMessage } from '@ledgerlens/core/evolution';
import { bankStatements, captures, clientGroups, eq, waConnections, withFirm, type Tx } from '@ledgerlens/db';
import { enqueue, evolution, getObject, keys, logger, putObject, RETRY } from '@ledgerlens/server';
import { passwordCandidates } from '@ledgerlens/core/file-password';
import { readZipEntry } from './zip-entry';
import { clientFilePasswords, findPdfPassword, hideInCapture, rememberFilePassword, unlockedPdf } from '@ledgerlens/server/file-passwords';
import { sendToDocuments } from './whatsapp-documents';
import { linkIntroCaption, readCaption } from './caption';

const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'application/pdf': 'pdf' };
const MAX_IMAGE = 10 * 1024 * 1024;
const MAX_DOCUMENT = 20 * 1024 * 1024;

/** Normalize for the model (§8.3): auto-rotate, ≤2000px long edge, JPEG q85. Original is kept too. */
export async function normalizeImage(buf: Buffer) {
  const img = sharp(buf, { failOn: 'error' }).rotate();
  const normalized = await img.clone().resize({ width: 2000, height: 2000, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
  const gray = await sharp(buf).rotate().resize(32, 32, { fit: 'fill' }).grayscale().raw().toBuffer();
  return { normalized, phash: phashFromGray(gray, 32), sha256: sha256Hex(buf) };
}

/** True when the bytes decode as a picture with a size (a cut-off or non-image file is false). */
export async function isReadableImage(buf: Buffer): Promise<boolean> {
  try {
    const m = await sharp(buf, { failOn: 'error' }).metadata();
    if (!m.width || !m.height) return false;
    await sharp(buf, { failOn: 'error' }).resize(8, 8).raw().toBuffer();
    return true;
  } catch {
    return false;
  }
}

async function failCapture(firmId: string, captureId: string, failed: string, error: string) {
  await withFirm(firmId, (tx) => tx.update(captures).set({ status: 'failed', error }).where(eq(captures.id, captureId)));
  logger.warn({ firmId, captureId, failed }, 'ingest-media: file cannot be read');
  return { failed };
}

type FileKind = 'csv' | 'xlsx' | 'pdf_text' | 'pdf_scanned' | 'image';

/** Files a WhatsApp file as a bank statement (statements inbox) and queues the intake job. */
async function routeToStatements(
  tx: Tx,
  c: { id: string; firmId: string; clientId: string | null },
  p: { buf: Buffer; fileName: string; mime: string; fileKind: FileKind },
) {
  if (!c.clientId) throw new Error('statement capture without a client');
  const statementId = randomUUID();
  const fileKey = keys.statement(c.firmId, statementId, p.fileName.replace(/[^\w.-]/g, '_'));
  await putObject(fileKey, p.buf, p.mime);
  await tx.insert(bankStatements).values({
    id: statementId,
    firmId: c.firmId,
    clientId: c.clientId,
    bankName: 'Unknown bank',
    fileKey,
    fileName: p.fileName,
    fileKind: p.fileKind,
    source: 'whatsapp',
    captureId: c.id,
    parseStatus: 'queued',
    status: 'uploaded',
  });
  await tx.update(captures).set({ status: 'statement', error: null }).where(eq(captures.id, c.id));
  return statementId;
}

/** A WhatsApp CSV / XLSX is routed to Statements only when a sheet looks like a bank statement. */
async function isBankStatementSheet(buf: Buffer, fileName: string): Promise<boolean> {
  const { readSheets, looksLikeBankStatement } = await import('@ledgerlens/core/statement');
  try {
    return (await readSheets(buf, fileName)).some((s) => looksLikeBankStatement(s.rows));
  } catch {
    return false; // unreadable as a sheet: Documents shows why
  }
}

/** Files a WhatsApp file in the client's Documents (sorted there like an upload); the capture closes as not_payment. */
async function fileInDocuments(firmId: string, c: typeof captures.$inferSelect, buf: Buffer, mime: string, fileName: string) {
  const ext = path.extname(fileName).slice(1).toLowerCase() || 'bin';
  const originalKey = keys.original(firmId, c.clientId, c.messageTs, c.id, ext);
  await putObject(originalKey, buf, mime);
  const [updated] = await withFirm(firmId, (tx) =>
    tx.update(captures).set({ originalKey, imageSha256: sha256Hex(buf), mime, bytes: buf.length, status: 'not_payment', error: null }).where(eq(captures.id, c.id)).returning(),
  );
  const documentId = updated ? await sendToDocuments(firmId, updated) : null;
  logger.info({ firmId, captureId: c.id, documentId, ext }, 'ingest-media file → client Documents');
  return { documentId };
}

/** Text-layer check for a WhatsApp PDF: bank statement (template/heuristic score) or probably a bill. */
async function classifyPdf(buf: Buffer): Promise<'statement' | 'scanned' | 'document' | 'locked'> {
  const { pdfTextRows, scoreStatementText, PdfPasswordError } = await import('@ledgerlens/core/statement-pdf');
  try {
    const r = await pdfTextRows(new Uint8Array(buf));
    if (!r.hasText) return 'scanned';
    return scoreStatementText(r.text).score >= 0.6 ? 'statement' : 'document';
  } catch (e) {
    // Password-protected PDFs from a client group are bank statements in practice (banks encrypt them).
    if (e instanceof PdfPasswordError) return 'locked';
    throw e;
  }
}

/** A locked PDF opened with the password in its caption, or one the client gave before. null: none of them opens it. */
async function unlockForClient(firmId: string, c: typeof captures.$inferSelect, buf: Buffer): Promise<Buffer | null> {
  if (!c.clientId) return null;
  const clientId = c.clientId;
  const known = await withFirm(firmId, (tx) => clientFilePasswords(tx, clientId));
  const password = await findPdfPassword(buf, [...passwordCandidates(c.caption), ...known]);
  if (!password) return null;
  await withFirm(firmId, async (tx) => {
    await rememberFilePassword(tx, clientId, [password]);
    await hideInCapture(tx, c.id, password);
  });
  logger.info({ firmId, captureId: c.id }, 'ingest-media: locked PDF opened with the client\'s password');
  return unlockedPdf(buf, password);
}

const MAX_ZIP_FILES = 300;
export const MAX_ZIP_TOTAL = 100 * 1024 * 1024; // unpacked bytes, guards against ZIP bombs
const ZIP_MIME: Record<string, string> = {
  pdf: 'application/pdf',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xls: 'application/vnd.ms-excel',
  csv: 'text/csv',
  xml: 'application/xml',
  json: 'application/json',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  zip: 'application/zip',
};

/**
 * A ZIP sent in a client group: every PDF / Excel / CSV / XML / JSON / image inside becomes its own capture (same group, sender,
 * time and caption) and goes through ingest-media like a file sent on its own. Other files inside are skipped.
 * The ZIP capture itself is closed as `not_entry` (it is a container, not an entry).
 */
export async function unpackWhatsAppZip(firmId: string, c: typeof captures.$inferSelect, buf: Buffer) {
  const fail = async (error: string) => {
    await withFirm(firmId, (tx) => tx.update(captures).set({ status: 'failed', error }).where(eq(captures.id, c.id)));
    return { failed: 'zip', error };
  };
  if ((c.waMessageId.match(/#zip-/g)?.length ?? 0) >= 4) return fail('Too many ZIP folders inside one another: send the files in it directly');
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buf);
  } catch {
    return fail('The ZIP file is damaged or password-protected');
  }
  const entries = Object.values(zip.files).filter(
    (f) => !f.dir && !/(^|\/)(__MACOSX|\.DS_Store|Thumbs\.db)/.test(f.name) && !path.basename(f.name).startsWith('.'),
  );
  const usable = entries.filter((f) => ZIP_MIME[path.extname(f.name).slice(1).toLowerCase()]);
  if (!usable.length) return fail('The ZIP has no PDF, Excel, CSV, XML, JSON or image files');

  // Every file in the ZIP that is not taken in is kept as a failed capture with its reason (a type that cannot be
  // read, more files than one ZIP may carry, the ZIP's total size): nothing inside is dropped unseen.
  const skipped: { name: string; reason: string }[] = entries
    .filter((f) => !ZIP_MIME[path.extname(f.name).slice(1).toLowerCase()])
    .map((f) => ({ name: path.basename(f.name), reason: `This file type (${path.extname(f.name) || 'no extension'}) cannot be read — send it as PDF, Excel, CSV or a photo` }));
  usable.slice(MAX_ZIP_FILES).forEach((f) => skipped.push({ name: path.basename(f.name), reason: `The ZIP has more than ${MAX_ZIP_FILES} files — send the rest in another ZIP` }));
  const children: string[] = [];
  let total = 0;
  for (const [i, f] of usable.slice(0, MAX_ZIP_FILES).entries()) {
    // Unpacked only up to what the ZIP may still hold: a ZIP bomb stops at the limit instead of filling memory.
    const read = await readZipEntry(f, MAX_ZIP_TOTAL - total);
    if ('tooBig' in read) {
      usable.slice(i, MAX_ZIP_FILES).forEach((g) => skipped.push({ name: path.basename(g.name), reason: `The ZIP is larger than ${MAX_ZIP_TOTAL / 1048576} MB unpacked — send the rest in another ZIP` }));
      break;
    }
    if ('damaged' in read) {
      skipped.push({ name: path.basename(f.name), reason: 'This file in the ZIP is damaged and cannot be opened — send it on its own' });
      continue;
    }
    const body = read.body;
    total += body.length;
    const name = path.basename(f.name);
    const mime = ZIP_MIME[path.extname(name).slice(1).toLowerCase()]!;
    const id = randomUUID();
    const key = keys.original(firmId, c.clientId, c.messageTs, id, path.extname(name).slice(1).toLowerCase()).replace(/\.orig\./, '.zip.');
    await putObject(key, body, mime);
    const inserted = await withFirm(firmId, (tx) =>
      tx
        .insert(captures)
        .values({
          id,
          firmId,
          clientId: c.clientId,
          clientGroupId: c.clientGroupId,
          waMessageId: `${c.waMessageId}#zip-${i}`,
          senderJid: c.senderJid,
          senderPhone: c.senderPhone,
          senderName: c.senderName,
          messageTs: c.messageTs,
          caption: c.caption,
          captionIntent: c.captionIntent,
          quotedMessageId: c.quotedMessageId,
          kind: 'document',
          documentName: name,
          documentMime: mime,
          mime,
          bytes: body.length,
          rawMessage: { upload: { key, mime, name, zipOf: c.id } },
          status: 'received',
        })
        .onConflictDoNothing({ target: [captures.waMessageId, captures.clientGroupId] })
        .returning({ id: captures.id }),
    );
    if (inserted[0]) children.push(inserted[0].id);
  }
  if (skipped.length) {
    await withFirm(firmId, (tx) =>
      tx
        .insert(captures)
        .values(
          skipped.map((sk, j) => ({
            firmId,
            clientId: c.clientId,
            clientGroupId: c.clientGroupId,
            waMessageId: `${c.waMessageId}#zip-skip-${j}`,
            senderJid: c.senderJid,
            senderPhone: c.senderPhone,
            senderName: c.senderName,
            messageTs: c.messageTs,
            caption: c.caption,
            kind: 'document' as const,
            documentName: sk.name,
            rawMessage: { zipOf: c.id },
            status: 'failed' as const,
            error: sk.reason,
          })),
        )
        .onConflictDoNothing({ target: [captures.waMessageId, captures.clientGroupId] }),
    );
  }
  await withFirm(firmId, (tx) => tx.update(captures).set({ status: 'not_entry', mime: 'application/zip', bytes: buf.length, error: skipped.length ? `${skipped.length} file(s) in the ZIP were not read — see each one's reason` : null }).where(eq(captures.id, c.id)));
  for (const id of children) await enqueue('ingest-media', { firmId, captureId: id }, { jobId: `ingest-${id}`, ...RETRY });
  logger.info({ firmId, captureId: c.id, files: children.length, inZip: entries.length }, 'ingest-media zip → unpacked');
  return { unpacked: children.length, skipped: skipped.length };
}

/**
 * ingest-media: read the caption first (stored on the capture), then download from Evolution → route (§5.1):
 *   document xls / xml / json   → client Documents (sorted there like an upload)
 *   document zip                → each PDF / Excel / CSV / XML / JSON / image inside becomes its own capture (see unpackWhatsAppZip)
 *   image                       → normalize → extract (AI classifies + reads); caption "statement…" → statements inbox
 *   document xlsx/csv           → statements inbox
 *   document pdf                → file name says statement / bank (or caption does) → statements inbox,
 *                                 else the client's Documents (sorted there like an upload)
 *   document image              → same as image
 */
export async function ingestMedia(firmId: string, captureId: string, deps: { download?: (instance: string, msg: WaMessage) => Promise<{ base64: string; mimetype: string }> } = {}) {
  const row = await withFirm(firmId, async (tx) => {
    const [r] = await tx
      .select({ c: captures, instance: waConnections.evolutionInstance })
      .from(captures)
      .leftJoin(clientGroups, eq(clientGroups.id, captures.clientGroupId))
      .leftJoin(waConnections, eq(waConnections.id, clientGroups.waConnectionId))
      .where(eq(captures.id, captureId));
    return r;
  });
  if (!row) return { skipped: 'missing' };
  const c = row.c;
  if (c.status !== 'received' || c.imageKey || c.originalKey) return { skipped: c.status };
  // A file sent without a caption after a text that introduces it: that text is its caption (same sender, one run).
  await linkIntroCaption(firmId, c);
  // Caption first: read and stored before the attachment is downloaded or read, so every step after uses it.
  const intent = await readCaption(firmId, c);
  if (intent) c.captionIntent = intent as unknown as Record<string, unknown>;
  // A file uploaded by hand in the app is already in storage; WhatsApp media is downloaded from Evolution.
  const upload = (c.rawMessage as { upload?: { key: string; mime: string } } | null)?.upload;
  const download =
    deps.download ??
    (upload
      ? async () => ({ base64: (await getObject(upload.key)).toString('base64'), mimetype: upload.mime })
      : (i: string, m: WaMessage) => evolution().getBase64FromMediaMessage(i, m));
  if (!upload && !row.instance) return { skipped: 'no WhatsApp connection' };
  const media = await download(row.instance ?? '', c.rawMessage as WaMessage);
  let buf: Buffer = Buffer.from(media.base64, 'base64');
  const mime = (c.kind === 'document' ? c.documentMime : null) || media.mimetype || c.mime || 'image/jpeg';
  const cls = c.kind === 'document' ? documentClass(mime, c.documentName) : 'image';
  // An empty file can never be read: failed at once with the reason, never retried.
  if (buf.length === 0) return failCapture(firmId, captureId, 'empty', 'The file is empty (0 bytes) — ask the client to send it again');
  if (buf.length > (cls === 'image' ? MAX_IMAGE : MAX_DOCUMENT))
    return failCapture(firmId, captureId, 'too_large', `The file is larger than ${cls === 'image' ? 10 : 20} MB — ask the client to send a smaller copy`);
  const fileName = c.documentName ?? `whatsapp-${captureId.slice(0, 8)}.${EXT[mime] ?? (cls === 'xlsx' ? 'xlsx' : cls === 'csv' ? 'csv' : 'bin')}`;

  if (cls === 'zip') return unpackWhatsAppZip(firmId, c, buf);

  // .xls / .xml / .json, or any other kind of file (Word, text…): not an entry or a statement here; the client's Documents keeps and sorts it like an upload.
  if (cls === 'file' || cls === null) return fileInDocuments(firmId, c, buf, mime, fileName);

  if ((cls === 'xlsx' || cls === 'csv') && !(await isBankStatementSheet(buf, fileName))) {
    // A creditors list, sales register, clarifications sheet…: not a bank statement, so Documents sorts it.
    return fileInDocuments(firmId, c, buf, mime, fileName);
  }

  if (cls === 'xlsx' || cls === 'csv') {
    const statementId = await withFirm(firmId, (tx) => routeToStatements(tx, c, { buf, fileName, mime, fileKind: cls }));
    await enqueue('statement-intake', { firmId, statementId }, { jobId: `stmt-${statementId}`, ...RETRY });
    logger.info({ firmId, captureId, statementId, cls }, 'ingest-media → statements inbox');
    return { statementId };
  }

  if (cls === 'pdf') {
    // Named as a bank statement (or captioned so) → statements inbox; every other PDF → the client's Documents,
    // which sorts it like an upload (bills / invoices become entries there; an unnamed statement still reaches Statements).
    let saysStatement = isStatementFileName(fileName) || isStatementCaption(c.caption);
    let kind = await classifyPdf(buf).catch(() => 'document' as const);
    if (kind === 'locked') {
      // Opened with the password in its caption or one this client gave before: from here it is an ordinary PDF.
      const open = await unlockForClient(firmId, c, buf);
      if (open) {
        buf = open;
        kind = await classifyPdf(buf).catch(() => 'document' as const);
        saysStatement ||= kind === 'statement'; // its own pages say so
      }
    }
    // A PDF still locked is a bank statement in practice: Statements holds it until its password comes.
    if (kind !== 'locked' && !saysStatement) return fileInDocuments(firmId, c, buf, 'application/pdf', fileName);
    const statementId = await withFirm(firmId, (tx) =>
      routeToStatements(tx, c, { buf, fileName, mime: 'application/pdf', fileKind: kind === 'scanned' ? 'pdf_scanned' : 'pdf_text' }),
    );
    await enqueue('statement-intake', { firmId, statementId }, { jobId: `stmt-${statementId}`, ...RETRY });
    logger.info({ firmId, captureId, statementId, kind }, 'ingest-media pdf (named statement) → statements inbox');
    return { statementId };
  }

  // Images (photos or image files)
  if (isStatementCaption(c.caption)) {
    const statementId = await withFirm(firmId, (tx) => routeToStatements(tx, c, { buf, fileName, mime, fileKind: 'image' }));
    await enqueue('statement-intake', { firmId, statementId }, { jobId: `stmt-${statementId}`, ...RETRY });
    logger.info({ firmId, captureId, statementId }, 'ingest-media caption → statements inbox');
    return { statementId };
  }
  // A damaged photo, or a file that is not a picture: retrying does not help, so it fails at once with the reason.
  if (!(await isReadableImage(buf)))
    return failCapture(firmId, captureId, 'unreadable', 'The photo could not be opened (damaged, or not a picture) — ask the client to send it again');
  const { normalized, phash, sha256 } = await normalizeImage(buf);
  const imageKey = keys.capture(firmId, c.clientId, c.messageTs, captureId, 'jpg');
  const originalKey = keys.original(firmId, c.clientId, c.messageTs, captureId, EXT[mime] ?? 'bin');
  await putObject(originalKey, buf, mime);
  await putObject(imageKey, normalized, 'image/jpeg');
  await withFirm(firmId, (tx) =>
    tx
      .update(captures)
      .set({ imageKey, originalKey, imageSha256: sha256, imagePhash: phash, mime, bytes: buf.length, status: 'queued', rawMessage: c.rawMessage })
      .where(eq(captures.id, captureId)),
  );
  await enqueue('extract', { firmId, captureId }, { jobId: `extract-${captureId}`, ...RETRY });
  logger.info({ firmId, captureId, imageKey, bytes: buf.length, sha256 }, 'ingest-media stored');
  return { imageKey, sha256, phash };
}
