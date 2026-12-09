import { z } from 'zod';
import { DOC_TYPE_CODES, docTypeLabel } from '@ledgerlens/core/documents';
import { and, auditLog, clientDocuments, eq, inArray, notInArray, or, transactions } from '@ledgerlens/db';
import { deleteObjects, enqueue, logger, scheduleBooksSync } from '@ledgerlens/server';
import { apiFirm, HttpError, route } from '../../../../../../shared/server/context';
import { SORT_JOB } from '../../../../documents';

const body = z.union([
  z.object({ docType: z.enum(DOC_TYPE_CODES) }), // a person names the type: final, no re-read
  z.object({ action: z.enum(['retry', 'checked']) }),
]);

async function load(c: Awaited<ReturnType<typeof apiFirm>>, id: string) {
  const [d] = await c.db((tx) => tx.select().from(clientDocuments).where(and(eq(clientDocuments.firmId, c.firmId), eq(clientDocuments.id, id))));
  if (!d) throw new HttpError(404, 'not found');
  return d;
}

export const PATCH = route(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const c = await apiFirm('review');
  const d = await load(c, id);
  const b = body.parse(await req.json());
  if ('docType' in b) {
    if (d.docType === 'zip_folder') throw new HttpError(409, 'A ZIP folder keeps its type: change the files inside it');
    let changed = false;
    await c.db(async (tx) => {
      // A readable file with its type named by a person is sorted; an unreadable one stays in "Can't read" until it is
      // read again ("Try again") or marked as checked.
      await tx.update(clientDocuments).set({ docType: b.docType, typeSource: 'person', confidence: 1, ...(d.status === 'cant_read' ? {} : { status: 'sorted', reason: null }) }).where(eq(clientDocuments.id, id));
      await tx.insert(auditLog).values({ firmId: c.firmId, actorUserId: c.user.id, action: 'document.type', entity: 'client_document', entityId: id, meta: { from: d.docType, to: b.docType } });
      // A new type means a new reading: entries made under the old type leave the Ledger (kept as rejected for the
      // audit trail; Books cancels their vouchers). The new type then makes its own entries, if it makes any.
      if (d.docType && d.docType !== b.docType) {
        const dropped = await tx
          .update(transactions)
          .set({ reviewState: 'rejected', remarks: `Its document "${d.fileName}" was changed from ${docTypeLabel(d.docType)} to ${docTypeLabel(b.docType)}`, reviewedBy: c.user.id, reviewedAt: new Date() })
          .where(and(eq(transactions.firmId, c.firmId), eq(transactions.documentId, id), notInArray(transactions.reviewState, ['rejected', 'duplicate'])))
          .returning({ id: transactions.id });
        if (dropped.length) await tx.insert(auditLog).values({ firmId: c.firmId, actorUserId: c.user.id, action: 'document.entries_removed', entity: 'client_document', entityId: id, meta: { entries: dropped.map((r) => r.id), reason: 'type changed' } });
        if (dropped.length) changed = true;
      }
    });
    if (changed) await scheduleBooksSync(c.firmId, d.clientId, 'document');
    // Now sure of the type: an invoice / bill / note is read into the Ledger (entries from an earlier type are replaced).
    if (d.status !== 'cant_read') await enqueue('document-sort', { firmId: c.firmId, documentId: id, enter: true }, { jobId: `doc-enter-${id}-${Date.now()}`, ...SORT_JOB });
    return Response.json({ ok: true });
  }
  if (b.action === 'retry') {
    if (d.docType === 'zip_folder' && d.status !== 'cant_read') throw new HttpError(409, 'The ZIP folder was already opened');
    await c.db((tx) => tx.update(clientDocuments).set({ status: 'uploaded', reason: null, ...(d.typeSource === 'person' ? {} : { docType: null, typeSource: null, confidence: null }) }).where(eq(clientDocuments.id, id)));
    await enqueue('document-sort', { firmId: c.firmId, documentId: id }, { jobId: `doc-${id}-${Date.now()}`, ...SORT_JOB });
    return Response.json({ ok: true });
  }
  // checked: kept as a record and handled by hand; not used for entries
  await c.db(async (tx) => {
    await tx.update(clientDocuments).set({ status: 'checked' }).where(eq(clientDocuments.id, id));
    await tx.insert(auditLog).values({ firmId: c.firmId, actorUserId: c.user.id, action: `document.${b.action}`, entity: 'client_document', entityId: id, meta: {} });
  });
  return Response.json({ ok: true });
});

/** Deletes the document (a ZIP: with the files taken out of it) and its stored files. */
export const DELETE = route(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const c = await apiFirm('review');
  const d = await load(c, id);
  const gone = await c.db(async (tx) => {
    const ids = (await tx.select({ id: clientDocuments.id }).from(clientDocuments).where(and(eq(clientDocuments.firmId, c.firmId), or(eq(clientDocuments.id, id), eq(clientDocuments.parentId, id))))).map((r) => r.id);
    // Entries read from it leave the Ledger (kept as rejected for the audit trail); Books cancels their vouchers.
    const dropped = await tx
      .update(transactions)
      .set({ reviewState: 'rejected', remarks: `Its document "${d.fileName}" was deleted`, reviewedBy: c.user.id, reviewedAt: new Date() })
      .where(and(eq(transactions.firmId, c.firmId), inArray(transactions.documentId, ids), notInArray(transactions.reviewState, ['rejected', 'duplicate'])))
      .returning({ id: transactions.id });
    if (dropped.length) await tx.insert(auditLog).values({ firmId: c.firmId, actorUserId: c.user.id, action: 'document.entries_removed', entity: 'client_document', entityId: id, meta: { entries: dropped.map((r) => r.id) } });
    const rows = await tx.delete(clientDocuments).where(and(eq(clientDocuments.firmId, c.firmId), inArray(clientDocuments.id, ids))).returning({ id: clientDocuments.id, key: clientDocuments.fileKey });
    await tx.insert(auditLog).values({ firmId: c.firmId, actorUserId: c.user.id, action: 'document.delete', entity: 'client_document', entityId: id, meta: { clientId: d.clientId, name: d.fileName, files: rows.length } });
    return rows;
  });
  await scheduleBooksSync(c.firmId, d.clientId, 'document-delete');
  await deleteObjects(gone.map((r) => r.key)).catch((e) => logger.warn({ id, err: (e as Error).message }, 'document delete: files not removed'));
  return Response.json({ ok: true, deleted: gone.length });
});
