/**
 * WhatsApp carries expenses; anything else a client sends there (a sales / purchase invoice, a bank statement) is
 * also filed in the client's Documents, so every document of the client is in one place. It is already worked out
 * from WhatsApp (its Ledger entry, or the Bank statements reader), so the Documents copy is not read again: it only
 * points at that entry / statement. Never breaks the WhatsApp flow.
 */
import { randomUUID } from 'node:crypto';
import type { DocType } from '@ledgerlens/core/document-types';
import { captures, clientDocuments, eq, transactions, withFirm } from '@ledgerlens/db';
import { getObject, keys, logger, publish, putObject } from '@ledgerlens/server';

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
        id, firmId, clientId: c.clientId!, fileName, mime: c.mime ?? null, bytes: body.length, fileKey, status: 'sorted', docType: p.docType,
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
