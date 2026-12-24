import { bankLines, bankStatements, eq, inArray, sql, transactions } from '@ledgerlens/db';
import { audit, deleteObjects, enqueue, logger } from '@ledgerlens/server';
import { apiFirm, route } from '../../../../../../shared/server/context';
import { loadStatement } from '../shared';

type Ctx = { params: Promise<{ id: string }> };

/**
 * Remove a statement file (e.g. uploaded twice by mistake). Its bank lines go with it; entries that were matched to
 * those lines become "Not checked" again (and lose a "paid via" that came only from that match). Audited,
 * with the opening balance it gave: the Books sync takes that out of the bank's ledger.
 */
export const DELETE = route(async (_req: Request, { params }: Ctx) => {
  const { id } = await params;
  const c = await apiFirm('reconcile');
  const r = await c.db(async (tx) => {
    const s = await loadStatement(tx, c.firmId, id);
    const lines = await tx.select({ id: bankLines.id }).from(bankLines).where(eq(bankLines.statementId, s.id));
    const lineIds = lines.map((l) => l.id);
    let unmatched = 0;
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
    await audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: 'statement.remove', entity: 'bank_statement', entityId: s.id, meta: { clientId: s.clientId, accountId: s.bankAccountId, openingPaise: s.openingBalancePaise == null ? null : Number(s.openingBalancePaise), fileName: s.fileName, bank: s.bankName, linesRemoved: lineIds.length, entriesUnmatched: unmatched, parseStatus: s.parseStatus } });
    return { clientId: s.clientId, fileKey: s.fileKey, linesRemoved: lineIds.length, entriesUnmatched: unmatched };
  });
  try {
    await deleteObjects([r.fileKey, `${r.fileKey}.parsed.json`]);
  } catch (e) {
    logger.warn({ firmId: c.firmId, statementId: id, err: String(e) }, 'statement file could not be deleted from storage');
  }
  await enqueue('reconcile', { firmId: c.firmId, clientId: r.clientId, reason: 'statement-removed' }, { jobId: `tally-${r.clientId}-${Math.floor(Date.now() / 60_000)}`, delay: 60_000 }).catch(() => undefined);
  return Response.json({ ok: true, linesRemoved: r.linesRemoved, entriesUnmatched: r.entriesUnmatched });
});
