/**
 * A job that has used all its retries is never left looking "queued" or "reading": the statement, document or WhatsApp
 * capture it was working on records that it failed, why, and what to do (try again / send a clearer copy). Work it
 * already finished is kept (saved reads are reused on "Try again").
 */
import { and, bankStatements, captures, clientDocuments, eq, inArray, isNull, withFirm } from '@ledgerlens/db';
import { logger } from '@ledgerlens/server';

const why = (err: string) => err.replace(/\s+/g, ' ').slice(0, 300);

export async function recordFinalFailure(queue: string, data: Record<string, unknown>, err: string): Promise<void> {
  const firmId = typeof data.firmId === 'string' ? data.firmId : null;
  if (!firmId) return;
  const reason = why(err);
  try {
    if (queue === 'statement-intake' && typeof data.statementId === 'string') {
      const statementId = data.statementId;
      await withFirm(firmId, async (tx) => {
        await tx.update(bankStatements).set({ parseStatus: 'failed', parseError: `Could not be read after several tries: ${reason}. Use "Read again" on the Bank statements page` })
          .where(and(eq(bankStatements.id, statementId), inArray(bankStatements.parseStatus, ['queued', 'extracting'])));
        await tx.update(clientDocuments).set({ result: { held: true, note: `Bank statement could not be read after several tries: ${reason} — use "Read again" on the Bank statements page` } })
          .where(eq(clientDocuments.statementId, statementId));
      });
    } else if (queue === 'document-sort' && typeof data.documentId === 'string') {
      const documentId = data.documentId;
      await withFirm(firmId, async (tx) => {
        // Not sorted yet: back to "uploaded" with the reason, so "Try again" starts it over. The sorter itself may
        // already have put it back (it does so before each retry): it still gets the reason, never a silent wait.
        await tx.update(clientDocuments).set({ status: 'uploaded', reason: `Processing failed after several tries: ${reason} — use "Try again"` })
          .where(and(eq(clientDocuments.id, documentId), inArray(clientDocuments.status, ['reading', 'uploaded'])));
        // Sorted, but its entry step failed: the result says so (never shown as filed / done).
        await tx.update(clientDocuments).set({ result: { note: `Processing failed after several tries: ${reason} — use "Try again"` } })
          .where(and(eq(clientDocuments.id, documentId), eq(clientDocuments.status, 'sorted'), isNull(clientDocuments.result), isNull(clientDocuments.statementId)));
      });
    } else if ((queue === 'extract' || queue === 'parse-text' || queue === 'ingest-media') && typeof data.captureId === 'string') {
      const captureId = data.captureId;
      await withFirm(firmId, (tx) => tx.update(captures).set({ status: 'failed', error: `Failed after several tries: ${reason} — use "Read again"` })
        .where(and(eq(captures.id, captureId), inArray(captures.status, ['received', 'queued', 'processing']))));
    }
  } catch (e) {
    logger.error({ queue, err: (e as Error).message }, 'could not record a final job failure');
  }
}
