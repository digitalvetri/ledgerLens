import { and, auditLog, bankLines, clientDocuments, entryProofs, eq, inArray, isNull, notInArray, or, transactions } from '@ledgerlens/db';
import { deleteObjects, logger, publish, scheduleBooksSync } from '@ledgerlens/server';
import { takeOutOfBooks } from '../../../../autoBooks';
import { apiFirm, HttpError, route } from '../../../../../../shared/server/context';

/** Deletes the document (a ZIP: with the files taken out of it) and its stored files. */
export const DELETE = route(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const c = await apiFirm('review');
  const [d] = await c.db((tx) => tx.select().from(clientDocuments).where(and(eq(clientDocuments.firmId, c.firmId), eq(clientDocuments.id, id))));
  if (!d) throw new HttpError(404, 'not found');
  const { ids, own } = await c.db(async (tx) => {
    const files = await tx.select({ id: clientDocuments.id, captureId: clientDocuments.captureId }).from(clientDocuments).where(and(eq(clientDocuments.firmId, c.firmId), or(eq(clientDocuments.id, id), eq(clientDocuments.parentId, id))));
    const ids = files.map((r) => r.id);
    const sent = files.flatMap((r) => (r.captureId ? [r.captureId] : [])); // the upload itself is not another proof
    // Entries only this file made (a sales list in Excel): nothing is left to show for them once it is deleted.
    const own = (await tx.select({ id: transactions.id }).from(transactions).where(and(eq(transactions.firmId, c.firmId), inArray(transactions.documentId, ids), isNull(transactions.captureId), notInArray(transactions.source, ['manual', 'statement'])))).map((r) => r.id);
    if (own.length && (await tx.select({ id: entryProofs.id }).from(entryProofs).where(and(eq(entryProofs.firmId, c.firmId), inArray(entryProofs.transactionId, own), sent.length ? notInArray(entryProofs.captureId, sent) : undefined)).limit(1)).length) throw new HttpError(409, 'An entry from this file also holds another photo or bill. Delete that photo or bill first.');
    return { ids, own };
  });
  // Books first: if a voucher cannot be cancelled (a locked period), nothing is deleted.
  const gone = await c.db(async (tx) => {
    if (own.length) {
      await takeOutOfBooks(tx, c.firmId, own, 'Document deleted');
      await tx.update(transactions).set({ duplicateOf: null }).where(and(eq(transactions.firmId, c.firmId), inArray(transactions.duplicateOf, own)));
      // The money still moved: a bank line such an entry explained is open again.
      await tx.update(bankLines).set({ transactionId: null, matchState: 'unmatched' }).where(and(eq(bankLines.firmId, c.firmId), inArray(bankLines.transactionId, own)));
      await tx.delete(transactions).where(and(eq(transactions.firmId, c.firmId), inArray(transactions.id, own)));
      await tx.insert(auditLog).values({ firmId: c.firmId, actorUserId: c.user.id, action: 'document.entries_deleted', entity: 'client_document', entityId: id, meta: { entries: own } });
    }
    // Entries that also have a photo leave the Ledger (kept as rejected for the audit trail); Books cancels their vouchers.
    const dropped = await tx
      .update(transactions)
      .set({ reviewState: 'rejected', remarks: `Its document "${d.fileName}" was deleted`, reviewedBy: c.user.id, reviewedAt: new Date() })
      .where(and(eq(transactions.firmId, c.firmId), inArray(transactions.documentId, ids), notInArray(transactions.reviewState, ['rejected', 'duplicate'])))
      .returning({ id: transactions.id });
    if (dropped.length) await tx.insert(auditLog).values({ firmId: c.firmId, actorUserId: c.user.id, action: 'document.entries_removed', entity: 'client_document', entityId: id, meta: { entries: dropped.map((r) => r.id) } });
    const rows = await tx.delete(clientDocuments).where(and(eq(clientDocuments.firmId, c.firmId), inArray(clientDocuments.id, ids))).returning({ id: clientDocuments.id, key: clientDocuments.fileKey });
    await tx.insert(auditLog).values({ firmId: c.firmId, actorUserId: c.user.id, action: 'document.delete', entity: 'client_document', entityId: id, meta: { clientId: d.clientId, name: d.fileName, files: rows.length } });
    return rows;
  }).catch((e: Error) => { throw e.name === 'BooksRefused' ? new HttpError(409, e.message) : e; });
  await scheduleBooksSync(c.firmId, d.clientId, 'document-delete');
  if (own.length) await publish(c.firmId, { type: 'books', clientId: d.clientId, posted: 0, cancelled: own.length, failed: 0 }).catch(() => undefined);
  await deleteObjects(gone.map((r) => r.key)).catch((e) => logger.warn({ id, err: (e as Error).message }, 'document delete: files not removed'));
  return Response.json({ ok: true, deleted: gone.length });
});
