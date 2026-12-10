import { createHash, randomUUID } from 'node:crypto';
import { clientDocuments, eq, type Tx } from '@ledgerlens/db';
import { audit, enqueue, keys, putObject } from '@ledgerlens/server';

/** Largest single file (the proxy body limit in next.config is set just above it). */
export const MAX_DOCUMENT_BYTES = 100 * 1024 * 1024;

const MIME: Record<string, string> = {
  pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', heic: 'image/heic',
  csv: 'text/csv', txt: 'text/plain', xml: 'application/xml', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xls: 'application/vnd.ms-excel', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', doc: 'application/msword', zip: 'application/zip',
};
export function docMime(name: string, given?: string | null): string {
  if (given && given !== 'application/octet-stream') return given;
  return MIME[(name.split('.').pop() ?? '').toLowerCase()] ?? 'application/octet-stream';
}

/** Types the browser may show inline; everything else is only ever downloaded (an uploaded HTML/SVG never runs here). */
export const INLINE_SAFE = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/gif']);

export const SORT_JOB = { attempts: 3, backoff: { type: 'exponential' as const, delay: 10_000 } };

/** Stores one uploaded file as a document of the client and queues it to be sorted. */
export async function storeDocument(
  db: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>,
  p: { firmId: string; clientId: string; userId: string; file: File; replaceId?: string; description?: string | null },
): Promise<string> {
  const id = p.replaceId ?? randomUUID();
  const body = Buffer.from(await p.file.arrayBuffer());
  const mime = docMime(p.file.name, p.file.type);
  const key = keys.document(p.firmId, p.clientId, `${id}-${Date.now().toString(36)}`, p.file.name);
  await putObject(key, body, mime);
  const sha256 = createHash('sha256').update(body).digest('hex');
  await db(async (tx) => {
    const fresh = { fileName: p.file.name, mime, bytes: body.length, fileKey: key, sha256, status: 'uploaded', docType: null, typeSource: null, confidence: null, reason: null, period: null, party: null, summary: null, modelUsed: null, uploadedBy: p.userId };
    if (p.replaceId) await tx.update(clientDocuments).set(fresh).where(eq(clientDocuments.id, id));
    // The description (what the files are for) is stored with the file before it is queued, so it is read first.
    else await tx.insert(clientDocuments).values({ id, firmId: p.firmId, clientId: p.clientId, ...fresh, description: p.description?.trim().slice(0, 1000) || null });
    await audit(tx, { firmId: p.firmId, actorUserId: p.userId, action: p.replaceId ? 'document.replace' : 'document.upload', entity: 'client_document', entityId: id, meta: { clientId: p.clientId, name: p.file.name, bytes: body.length, mime } });
  });
  await enqueue('document-sort', { firmId: p.firmId, documentId: id }, { jobId: `doc-${id}-${Date.now()}`, ...SORT_JOB });
  return id;
}
