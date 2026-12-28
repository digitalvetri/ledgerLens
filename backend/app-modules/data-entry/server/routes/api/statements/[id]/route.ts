import { and, bankLines, bankStatements, eq, inArray, sql, transactions } from '@ledgerlens/db';
import { audit, deleteObjects, enqueue, logger, publish, scheduleBooksSync } from '@ledgerlens/server';
import { takeOutOfBooks } from '../../../../autoBooks';
import { takeStatementFromBooks } from '../../../../statementProof';
import { apiFirm, HttpError, route } from '../../../../../../shared/server/context';
import { loadStatement } from '../../../../../../statements/server/routes/api/statements/shared';

type Ctx = { params: Promise<{ id: string }> };

/**
 * Remove a statement file (e.g. uploaded twice by mistake). Its bank lines go with it, and so do the entries
 * only those lines made, with their Books vouchers. Entries with a proof of their own (a photo, a bill) that were matched to
 * those lines stay and become "Not checked" again (and lose a "paid via" that came only from that match). Audited,
 * with the opening balance it gave: the Books sync takes that out of the bank's ledger.
 */
export const DELETE = route(async (_req: Request, { params }: Ctx) => {
  const { id } = await params;
  const c = await apiFirm('reconcile');
  await c.db((tx) => loadStatement(tx, c.firmId, id));
  // Books first: if a voucher cannot be cancelled (a locked period), nothing is deleted.
  const made = await takeStatementFromBooks(c.firmId, id).catch((e: Error) => {
    throw new HttpError(409, `Its Books voucher could not be cancelled: ${e.message}`);
  });
  const r = await c.db(async (tx) => {
    await takeOutOfBooks(tx, c.firmId, made.entries, 'Bank statement deleted');
    const s = await loadStatement(tx, c.firmId, id);
    const lines = await tx.select({ id: bankLines.id }).from(bankLines).where(eq(bankLines.statementId, s.id));
    const lineIds = lines.map((l) => l.id);
    let unmatched = 0;
    if (made.entries.length) {
      await tx.update(transactions).set({ duplicateOf: null }).where(and(eq(transactions.firmId, c.firmId), inArray(transactions.duplicateOf, made.entries)));
      await tx.delete(transactions).where(and(eq(transactions.firmId, c.firmId), inArray(transactions.id, made.entries)));
    }
    if (lineIds.length) {
      const rows = await tx
        .update(transactions)
        .set({
          reconState: 'unreconciled',
          bankLineId: null,
          reconConfidence: null,
          accountId: sql`case when ${transactions.accountSource} = 'bank_match' then null else ${transactions.accountId} end`,
          accountSource: sql`case when ${transactions.accountSource} = 'bank_match' then 'auto'::account_source else ${transactions.accountSource} end`,
        })
        .where(inArray(transactions.bankLineId, lineIds))
        .returning({ id: transactions.id });
      unmatched = rows.length;
    }
    await tx.delete(bankStatements).where(eq(bankStatements.id, s.id)); // bank_lines cascade
    await audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: 'statement.remove', entity: 'bank_statement', entityId: s.id, meta: { clientId: s.clientId, accountId: s.bankAccountId, openingPaise: s.openingBalancePaise == null ? null : Number(s.openingBalancePaise), fileName: s.fileName, bank: s.bankName, linesRemoved: lineIds.length, entriesUnmatched: unmatched, entriesRemoved: made.entries.length, booksVouchersCancelled: made.cancelled, parseStatus: s.parseStatus } });
    return { clientId: s.clientId, fileKey: s.fileKey, linesRemoved: lineIds.length, entriesUnmatched: unmatched };
  }).catch((e: Error) => { throw e.name === 'BooksRefused' ? new HttpError(409, e.message) : e; });
  try {
    await deleteObjects([r.fileKey, `${r.fileKey}.parsed.json`]);
  } catch (e) {
    logger.warn({ firmId: c.firmId, statementId: id, err: String(e) }, 'statement file could not be deleted from storage');
  }
  await enqueue('reconcile', { firmId: c.firmId, clientId: r.clientId, reason: 'statement-removed' }, { jobId: `tally-${r.clientId}-${Math.floor(Date.now() / 60_000)}`, delay: 60_000 }).catch(() => undefined);
  await scheduleBooksSync(c.firmId, r.clientId, 'statement-deleted');
  if (made.cancelled) await publish(c.firmId, { type: 'books', clientId: r.clientId, posted: 0, cancelled: made.cancelled, failed: 0 });
  return Response.json({ ok: true, linesRemoved: r.linesRemoved, entriesUnmatched: r.entriesUnmatched, entriesRemoved: made.entries.length });
});
