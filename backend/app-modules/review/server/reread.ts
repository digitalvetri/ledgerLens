import 'server-only';
import { and, captures, deCapturePostings, entryProofs, eq, ne, sql, transactions } from '@ledgerlens/db';
import { audit, enqueue, RETRY, scheduleRetally } from '@ledgerlens/server';
import { HttpError, type FirmContext } from '../../shared/server/context';

/**
 * Review → "Read again with AI": throw away an unsure reading and send the screenshot through extraction again
 * (the firm's own API key; the stronger model steps in automatically when the first read fails a check).
 * Only for a reading nobody has built on yet: still in Review, no voucher, no bank match, no transfer pair and
 * no other proof merged into it. Copies marked duplicates of it are re-pointed to the fresh entry by the worker. The capture keeps its file and history (audit).
 */
export async function rereadTransaction(c: FirmContext, id: string) {
  const captureId: string = await c.db(async (tx) => {
    const [t] = await tx.select().from(transactions).where(and(eq(transactions.firmId, c.firmId), eq(transactions.id, id)));
    if (!t) throw new HttpError(404, 'not found');
    if (t.reviewState !== 'needs_review') throw new HttpError(409, 'Only an entry waiting in Review can be read again');
    if (!t.captureId || !['screenshot', 'bill'].includes(t.source)) throw new HttpError(409, 'Only a screenshot or bill can be read again');
    if (t.bankLineId || t.transferId) throw new HttpError(409, 'This entry is matched to the bank — fix it by hand instead');
    const [cap] = await tx.select().from(captures).where(eq(captures.id, t.captureId));
    if (!cap || (!cap.imageKey && !cap.originalKey) || cap.imageDeletedAt) throw new HttpError(410, 'The image is no longer available');
    const [used] = await tx
      .select({
        n: sql<number>`(select count(*) from ${deCapturePostings} where ${deCapturePostings.transactionId} = ${id})
          + (select count(*) from ${entryProofs} where ${entryProofs.transactionId} = ${id} and ${entryProofs.captureId} is distinct from ${t.captureId})`.mapWith(Number),
      })
      .from(sql`(select 1) x`);
    if ((used?.n ?? 0) > 0) throw new HttpError(409, 'Other proofs or a voucher already use this entry — fix it by hand instead');

    await tx.delete(transactions).where(and(eq(transactions.id, id), ne(transactions.reviewState, 'approved')));
    // The caption is read again too, by today's rules (one linked from another message keeps its reading).
    await tx.update(captures).set({ status: 'queued', error: null, ...(cap.captionSource ? {} : { captionIntent: null }) }).where(eq(captures.id, cap.id));
    await scheduleRetally(tx, c.firmId, t.clientId, t.txnAt, 'reread');
    await audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: 'transaction.reread', entity: 'capture', entityId: cap.id, meta: { transactionId: id, shortId: t.shortId, flags: t.validationFlags, model: t.modelUsed } });
    return cap.id;
  });
  await enqueue('extract', { firmId: c.firmId, captureId, replaces: id }, { jobId: `extract-${captureId}-reread-${Date.now()}`, ...RETRY });
  return { captureId };
}
