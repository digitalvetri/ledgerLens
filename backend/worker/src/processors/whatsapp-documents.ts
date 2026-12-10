/**
 * WhatsApp carries expenses; anything else a client sends there (a sales / purchase invoice, a bank statement) is
 * also filed in the client's Documents, so every document of the client is in one place. It is already worked out
 * from WhatsApp (its Ledger entry, or the Bank statements reader), so the Documents copy is not read again: it only
 * points at that entry / statement. Never breaks the WhatsApp flow.
 */
import { createHash, randomUUID } from 'node:crypto';
import type { DocType } from '@ledgerlens/core/document-types';
import { and, captures, clientDocuments, eq, transactions, withFirm } from '@ledgerlens/db';
import { enqueue, getObject, keys, lockClient, logger, publish, putObject } from '@ledgerlens/server';

export async function fileWhatsAppDocument(
  firmId: string,
  c: typeof captures.$inferSelect,
  p: { docType: DocType; transactionId?: string | null; statementId?: string | null; party?: string | null },
): Promise<string | null> {
  if (!c.clientId) return null;
  try {
    const key = c.originalKey ?? c.imageKey;
    if (!key) return null;
    const body = await getObject(key);
    const id = randomUUID();
    const ext = c.mime === 'application/pdf' ? 'pdf' : (key.split('.').pop() ?? 'jpg');
    const fileName = c.documentName ?? `WhatsApp ${c.messageTs.toISOString().slice(0, 10)} ${id.slice(0, 4)}.${ext}`;
    const fileKey = keys.document(firmId, c.clientId, id, fileName);
    await putObject(fileKey, body, c.mime ?? 'application/octet-stream');
    await withFirm(firmId, async (tx) => {
      await tx.insert(clientDocuments).values({
        id, firmId, clientId: c.clientId!, fileName, mime: c.mime ?? null, bytes: body.length, fileKey, sha256: createHash('sha256').update(body).digest('hex'), status: 'sorted', docType: p.docType,
        typeSource: 'whatsapp', confidence: 1, party: p.party ?? null, captureId: c.id, statementId: p.statementId ?? null, summary: 'Sent on WhatsApp',
      });
      if (p.transactionId) await tx.update(transactions).set({ documentId: id }).where(eq(transactions.id, p.transactionId));
    });
    await publish(firmId, { type: 'document', clientId: c.clientId, documentId: id, status: 'sorted' });
    return id;
  } catch (e) {
    logger.warn({ firmId, captureId: c.id, err: (e as Error).message }, 'whatsapp document: not filed');
    return null;
  }
}

/** A WhatsApp file that is a document rather than a photo: PDF, spreadsheet or a named attachment. */
export function isDocumentFile(c: Pick<typeof captures.$inferSelect, 'mime' | 'documentName'>): boolean {
  const name = c.documentName ?? '';
  return c.mime === 'application/pdf' || /spreadsheet|excel|csv/i.test(c.mime ?? '') || /\.(pdf|xlsx|xls|csv)$/i.test(name);
}

/**
 * A document sent on WhatsApp that is not a payment, bill or bank statement (a GST return, loan papers, a challan, an
 * opening trial balance…): filed in the client's Documents and sorted there like an upload, so it reaches the same
 * handler instead of stopping at "not a payment". Returns the new document's id, or null when it could not be filed.
 */
export async function sendToDocuments(firmId: string, c: typeof captures.$inferSelect): Promise<string | null> {
  if (!c.clientId) return null;
  try {
    const key = c.originalKey ?? c.imageKey;
    if (!key) return null;
    const body = await getObject(key);
    const sha256 = createHash('sha256').update(body).digest('hex');
    // The same file sent again (or already uploaded): filed once — no second copy, no second read.
    const [have] = await withFirm(firmId, (tx) => tx.select({ id: clientDocuments.id }).from(clientDocuments)
      .where(and(eq(clientDocuments.clientId, c.clientId!), eq(clientDocuments.sha256, sha256))).limit(1));
    if (have) return have.id;
    const id = randomUUID();
    const ext = c.mime === 'application/pdf' ? 'pdf' : (key.split('.').pop() ?? 'bin');
    const fileName = c.documentName ?? `WhatsApp ${c.messageTs.toISOString().slice(0, 10)} ${id.slice(0, 4)}.${ext}`;
    const fileKey = keys.document(firmId, c.clientId, id, fileName);
    await putObject(fileKey, body, c.mime ?? 'application/octet-stream');
    // Checked again under the client's lock: the same file arriving twice at once is filed once.
    const filed = await withFirm(firmId, async (tx) => {
      await lockClient(tx, c.clientId);
      const [again] = await tx.select({ id: clientDocuments.id }).from(clientDocuments)
        .where(and(eq(clientDocuments.clientId, c.clientId!), eq(clientDocuments.sha256, sha256))).limit(1);
      if (again) return again.id;
      await tx.insert(clientDocuments).values({
        id, firmId, clientId: c.clientId!, fileName, mime: c.mime ?? null, bytes: body.length, fileKey, sha256, status: 'uploaded', captureId: c.id, summary: 'Sent on WhatsApp',
      });
      return id;
    });
    if (filed !== id) return filed;
    await enqueue('document-sort', { firmId, documentId: id }, { jobId: `doc-${id}`, attempts: 3, backoff: { type: 'exponential', delay: 10_000 } });
    return id;
  } catch (e) {
    logger.warn({ firmId, captureId: c.id, err: (e as Error).message }, 'whatsapp document: not sent to Documents');
    return null;
  }
}
