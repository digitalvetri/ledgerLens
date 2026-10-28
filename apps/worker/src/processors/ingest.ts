import sharp from 'sharp';
import { phashFromGray, sha256Hex } from '@ledgerlens/core';
import type { WaMessage } from '@ledgerlens/core/evolution';
import { captures, clientGroups, eq, waConnections, withFirm } from '@ledgerlens/db';
import { enqueue, evolution, keys, logger, putObject, RETRY } from '@ledgerlens/server';

const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic' };

/** Normalize for the model (§8.3): auto-rotate, ≤2000px long edge, JPEG q85. Original is kept too. */
export async function normalizeImage(buf: Buffer) {
  const img = sharp(buf, { failOn: 'error' }).rotate();
  const normalized = await img.clone().resize({ width: 2000, height: 2000, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
  const gray = await sharp(buf).rotate().resize(32, 32, { fit: 'fill' }).grayscale().raw().toBuffer();
  return { normalized, phash: phashFromGray(gray, 32), sha256: sha256Hex(buf) };
}

/** ingest-media: download from Evolution → hash → normalize → store → queue extract. */
export async function ingestMedia(firmId: string, captureId: string, deps: { download?: (instance: string, msg: WaMessage) => Promise<{ base64: string; mimetype: string }> } = {}) {
  const row = await withFirm(firmId, async (tx) => {
    const [r] = await tx
      .select({ c: captures, instance: waConnections.evolutionInstance })
      .from(captures)
      .innerJoin(clientGroups, eq(clientGroups.id, captures.clientGroupId))
      .innerJoin(waConnections, eq(waConnections.id, clientGroups.waConnectionId))
      .where(eq(captures.id, captureId));
    return r;
  });
  if (!row) return { skipped: 'missing' };
  const c = row.c;
  if (c.status !== 'received' || c.imageKey) return { skipped: c.status };
  const download = deps.download ?? ((i, m) => evolution().getBase64FromMediaMessage(i, m));
  const media = await download(row.instance, c.rawMessage as WaMessage);
  const buf = Buffer.from(media.base64, 'base64');
  if (buf.length > 10 * 1024 * 1024) {
    await withFirm(firmId, (tx) => tx.update(captures).set({ status: 'failed', error: 'image larger than 10 MB' }).where(eq(captures.id, captureId)));
    return { failed: 'too_large' };
  }
  const mime = media.mimetype || c.mime || 'image/jpeg';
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
