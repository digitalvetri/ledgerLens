import { randomUUID } from 'node:crypto';
import { and, captures, clients, eq } from '@ledgerlens/db';
import { audit, enqueue, keys, putObject, RETRY } from '@ledgerlens/server';
import { statedPasswords } from '@ledgerlens/core/file-password';
import { rememberFilePassword, retryLockedFiles } from '@ledgerlens/server/file-passwords';
import { apiFirm, HttpError, route } from '../../../../../../shared/server/context';

const MAX_IMAGE = 10 * 1024 * 1024;
const MAX_PDF = 20 * 1024 * 1024;
const OK = /^(image\/(jpeg|png|webp|heic)|application\/pdf)$/;

/**
 * Upload payment screenshots / bills / invoices by hand (not through WhatsApp). Each file becomes a capture of the
 * client and goes through the same pipeline as a WhatsApp photo: read (AI) → screenshot or bill → merged with a
 * matching payment → books → tally. Statements uploaded here are routed to Statements by the classifier.
 */
export const POST = route(async (req: Request) => {
  const c = await apiFirm('review');
  const form = await req.formData();
  const clientId = String(form.get('clientId') ?? '');
  // One caption per file, same order (optional): read first, exactly like a WhatsApp caption.
  // Paired before empty files are dropped, so a caption never moves to another file.
  const captions = form.getAll('captions').map((x) => String(x).trim().slice(0, 1000));
  const files = form
    .getAll('files')
    .map((file, i) => ({ file, caption: captions[i] || null }))
    .filter((x): x is { file: File; caption: string | null } => x.file instanceof File && x.file.size > 0);
  if (!/^[0-9a-f-]{36}$/.test(clientId)) throw new HttpError(400, 'clientId required');
  if (!files.length) throw new HttpError(400, 'Choose at least one photo or PDF');
  if (files.length > 30) throw new HttpError(400, 'Up to 30 files at a time');
  const [cl] = await c.db((tx) => tx.select({ id: clients.id }).from(clients).where(and(eq(clients.firmId, c.firmId), eq(clients.id, clientId))));
  if (!cl) throw new HttpError(404, 'client not found');

  const ids: string[] = [];
  const skipped: { name: string; reason: string }[] = [];
  const now = new Date();
  let passwords = false;
  for (const { file: f, caption } of files) {
    const said = statedPasswords(caption);
    const mime = f.type === 'image/jpg' ? 'image/jpeg' : f.type || (/\.pdf$/i.test(f.name) ? 'application/pdf' : '');
    if (!OK.test(mime)) {
      skipped.push({ name: f.name, reason: 'Only photos (JPG, PNG, WEBP) and PDF files' });
      continue;
    }
    const isPdf = mime === 'application/pdf';
    if (f.size > (isPdf ? MAX_PDF : MAX_IMAGE)) {
      skipped.push({ name: f.name, reason: `Larger than ${isPdf ? 20 : 10} MB` });
      continue;
    }
    const id = randomUUID();
    const ext = isPdf ? 'pdf' : (mime.split('/')[1] ?? 'jpg').replace('jpeg', 'jpg');
    const key = `${keys.original(c.firmId, clientId, now, id, ext).replace(/\.orig\./, '.upload.')}`;
    await putObject(key, Buffer.from(await f.arrayBuffer()), mime);
    await c.db(async (tx) => {
      await tx.insert(captures).values({
        id,
        firmId: c.firmId,
        clientId,
        clientGroupId: null,
        waMessageId: `UPLOAD-${id}`,
        senderName: c.user.name ? `${c.user.name} (uploaded)` : 'Uploaded in the app',
        messageTs: now,
        caption: said.masked || null,
        kind: isPdf ? 'document' : 'image',
        documentName: isPdf ? f.name : null,
        documentMime: isPdf ? mime : null,
        mime,
        bytes: f.size,
        rawMessage: { upload: { key, mime, name: f.name, by: c.user.id } },
        status: 'received',
      });
      for (const p of said.passwords) await rememberFilePassword(tx, clientId, p);
      await audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: 'capture.upload', entity: 'capture', entityId: id, meta: { clientId, name: f.name, bytes: f.size, mime, captioned: !!said.masked } });
    });
    if (said.passwords.length) passwords = true;
    await enqueue('ingest-media', { firmId: c.firmId, captureId: id }, { jobId: `ingest-${id}`, ...RETRY });
    ids.push(id);
  }
  if (passwords) await retryLockedFiles(c.firmId, clientId);
  return Response.json({ ids, skipped }, { status: ids.length ? 201 : 400 });
});
