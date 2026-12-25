import { and, auditLog, bankLines, captures, entryProofs, eq, inArray, ne, transactions } from '@ledgerlens/db';
import { deleteObjects, logger, publish, scheduleBooksSync } from '@ledgerlens/server';
import { removeEntriesFromBooks } from '../../../../autoBooks';
import { apiFirm, HttpError, route } from '../../../../../../shared/server/context';

/**
 * Deletes a WhatsApp / uploaded photo or file for good: the file, its read data and the Ledger entry it made. A Books
 * voucher made from that entry is cancelled first (so Books never keeps a voucher with no entry behind it). Refused
 * when the entry also holds another proof (a bill attached to the screenshot): remove that entry in the Ledger instead.
 */
export const DELETE = route(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const c = await apiFirm('review');
  const [cap] = await c.db((tx) => tx.select().from(captures).where(and(eq(captures.firmId, c.firmId), eq(captures.id, id))));
  if (!cap) throw new HttpError(404, 'not found');

  const entries = await c.db((tx) => tx.select({ id: transactions.id }).from(transactions).where(and(eq(transactions.firmId, c.firmId), eq(transactions.captureId, cap.id))));
  const txIds = entries.map((e) => e.id);
  if (txIds.length) {
    const others = await c.db((tx) =>
      tx.select({ id: entryProofs.id }).from(entryProofs).where(and(inArray(entryProofs.transactionId, txIds), ne(entryProofs.captureId, cap.id))).limit(1),
    );
    if (others.length) throw new HttpError(409, 'This entry also holds another photo or bill. Open it in the Ledger and remove it there.');
  }

  // Books first: if a voucher cannot be cancelled (a locked period), nothing is deleted.
  let cancelled = 0;
  try {
    cancelled = await removeEntriesFromBooks(c.firmId, txIds, 'Photo deleted');
  } catch (e) {
    throw new HttpError(409, `Its Books voucher could not be cancelled: ${(e as Error).message}`);
  }

  await c.db(async (tx) => {
    // Entries marked as a duplicate of this one keep their state but no longer point at a deleted entry.
    if (txIds.length) await tx.update(transactions).set({ duplicateOf: null }).where(and(eq(transactions.firmId, c.firmId), inArray(transactions.duplicateOf, txIds)));
    // The money still moved: a bank line this entry explained is open again.
    if (txIds.length) await tx.update(bankLines).set({ transactionId: null, matchState: 'unmatched' }).where(and(eq(bankLines.firmId, c.firmId), inArray(bankLines.transactionId, txIds)));
    await tx.delete(captures).where(eq(captures.id, cap.id)); // cascades to its entry and proofs
    await tx.insert(auditLog).values({
      firmId: c.firmId, actorUserId: c.user.id, action: 'capture.delete', entity: 'capture', entityId: cap.id,
      meta: { clientId: cap.clientId, status: cap.status, entries: txIds, booksVouchersCancelled: cancelled },
    });
  });

  const files = [cap.imageKey, cap.originalKey].filter((k): k is string => !!k);
  if (files.length) await deleteObjects([...new Set(files)]).catch((e) => logger.warn({ captureId: cap.id, err: (e as Error).message }, 'photo delete: file not removed'));
  if (cap.clientId) {
    await scheduleBooksSync(c.firmId, cap.clientId, 'capture-deleted');
    if (cancelled) await publish(c.firmId, { type: 'books', clientId: cap.clientId, posted: 0, cancelled, failed: 0 });
  }
  return Response.json({ ok: true, entries: txIds.length, booksVouchersCancelled: cancelled });
});
