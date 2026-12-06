import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { phashFromGray, sha256Hex } from '@ledgerlens/core';
import { documentClass, isStatementCaption, type WaMessage } from '@ledgerlens/core/evolution';
import { bankStatements, captures, clientGroups, eq, waConnections, withFirm, type Tx } from '@ledgerlens/db';
import { enqueue, evolution, getObject, keys, logger, putObject, RETRY } from '@ledgerlens/server';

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

/** Text-layer check for a WhatsApp PDF: bank statement (template/heuristic score) or probably a bill. */
async function classifyPdf(buf: Buffer): Promise<'statement' | 'scanned' | 'document'> {
  const { pdfTextRows, scoreStatementText, PdfPasswordError } = await import('@ledgerlens/core/statement-pdf');
  try {
    const r = await pdfTextRows(new Uint8Array(buf));
    if (!r.hasText) return 'scanned';
    return scoreStatementText(r.text).score >= 0.6 ? 'statement' : 'document';
  } catch (e) {
    // Password-protected PDFs from a client group are bank statements in practice (banks encrypt them).
    if (e instanceof PdfPasswordError) return 'statement';
    throw e;
  }
}

/**
 * ingest-media: download from Evolution → route (§5.1):
 *   image                       → normalize → extract (AI classifies + reads); caption "statement…" → statements inbox
 *   document xlsx/csv           → statements inbox
 *   document pdf, text layer    → statement score ≥ 0.6 → statements inbox, else extract (bill/invoice)
 *   document pdf, no text layer → extract (AI classifies)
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
  // A file uploaded by hand in the app is already in storage; WhatsApp media is downloaded from Evolution.
  const upload = (c.rawMessage as { upload?: { key: string; mime: string } } | null)?.upload;
  const download =
    deps.download ??
    (upload
      ? async () => ({ base64: (await getObject(upload.key)).toString('base64'), mimetype: upload.mime })
      : (i: string, m: WaMessage) => evolution().getBase64FromMediaMessage(i, m));
  if (!upload && !row.instance) return { skipped: 'no WhatsApp connection' };
  const media = await download(row.instance ?? '', c.rawMessage as WaMessage);
  const buf = Buffer.from(media.base64, 'base64');
  const mime = (c.kind === 'document' ? c.documentMime : null) || media.mimetype || c.mime || 'image/jpeg';
  const cls = c.kind === 'document' ? documentClass(mime, c.documentName) : 'image';
  if (buf.length > (cls === 'image' ? MAX_IMAGE : MAX_DOCUMENT)) {
    await withFirm(firmId, (tx) => tx.update(captures).set({ status: 'failed', error: `file larger than ${cls === 'image' ? 10 : 20} MB` }).where(eq(captures.id, captureId)));
    return { failed: 'too_large' };
  }
  const fileName = c.documentName ?? `whatsapp-${captureId.slice(0, 8)}.${EXT[mime] ?? (cls === 'xlsx' ? 'xlsx' : cls === 'csv' ? 'csv' : 'bin')}`;

  if (cls === 'xlsx' || cls === 'csv') {
    const statementId = await withFirm(firmId, (tx) => routeToStatements(tx, c, { buf, fileName, mime, fileKind: cls }));
    await enqueue('statement-intake', { firmId, statementId }, { jobId: `stmt-${statementId}`, ...RETRY });
    logger.info({ firmId, captureId, statementId, cls }, 'ingest-media → statements inbox');
    return { statementId };
  }

  if (cls === 'pdf') {
    const kind = await classifyPdf(buf);
    if (kind === 'statement') {
      const statementId = await withFirm(firmId, (tx) => routeToStatements(tx, c, { buf, fileName, mime: 'application/pdf', fileKind: 'pdf_text' }));
      await enqueue('statement-intake', { firmId, statementId }, { jobId: `stmt-${statementId}`, ...RETRY });
      logger.info({ firmId, captureId, statementId }, 'ingest-media pdf → statements inbox');
      return { statementId };
    }
    // Bill / invoice PDF (or a scanned PDF of anything): the extractor classifies and reads it in one call.
    const originalKey = keys.original(firmId, c.clientId, c.messageTs, captureId, 'pdf');
    await putObject(originalKey, buf, 'application/pdf');
    await withFirm(firmId, (tx) =>
      tx.update(captures).set({ originalKey, imageSha256: sha256Hex(buf), mime: 'application/pdf', bytes: buf.length, status: 'queued' }).where(eq(captures.id, captureId)),
    );
    await enqueue('extract', { firmId, captureId }, { jobId: `extract-${captureId}`, ...RETRY });
    logger.info({ firmId, captureId, kind }, 'ingest-media pdf → extract');
    return { originalKey, pdf: kind };
  }

  // Images (photos or image files)
  if (isStatementCaption(c.caption)) {
    const statementId = await withFirm(firmId, (tx) => routeToStatements(tx, c, { buf, fileName, mime, fileKind: 'image' }));
    await enqueue('statement-intake', { firmId, statementId }, { jobId: `stmt-${statementId}`, ...RETRY });
    logger.info({ firmId, captureId, statementId }, 'ingest-media caption → statements inbox');
    return { statementId };
  }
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
