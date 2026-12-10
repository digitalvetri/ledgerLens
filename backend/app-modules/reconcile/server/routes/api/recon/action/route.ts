import { z } from 'zod';
import { and, bankLines, bankStatements, eq, transactions } from '@ledgerlens/db';
import { audit, lockClient, retireStatementEntry } from '@ledgerlens/server';
import { apiFirm, HttpError, route } from '../../../../../../shared/server/context';

const schema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('match'), transactionId: z.uuid(), bankLineId: z.uuid() }),
  z.object({ action: z.literal('unmatch'), transactionId: z.uuid() }),
  z.object({ action: z.literal('accept'), transactionId: z.uuid(), note: z.string().trim().min(3).max(500) }),
  z.object({ action: z.literal('ignore_line'), bankLineId: z.uuid(), note: z.string().max(500).optional(), reason: z.enum(['bank_charge', 'interest', 'sms_charge', 'gst_on_charges', 'own_transfer', 'no_proof_needed']).optional() }),
  z.object({ action: z.literal('unignore_line'), bankLineId: z.uuid() }),
]);

/** Manual reconciliation (§10). Every change is written to audit_log (Gate 6.3). */
export const POST = route(async (req: Request) => {
  const c = await apiFirm('reconcile');
  const b = schema.parse(await req.json());
  await c.db(async (tx) => {
    // Lock the client first, then read: a worker matching the same line at the same moment waits, and we act on what it wrote.
    const clientId = 'transactionId' in b
      ? (await tx.select({ clientId: transactions.clientId }).from(transactions).where(and(eq(transactions.firmId, c.firmId), eq(transactions.id, b.transactionId))))[0]?.clientId
      : (await tx.select({ clientId: bankStatements.clientId }).from(bankLines).innerJoin(bankStatements, eq(bankStatements.id, bankLines.statementId)).where(and(eq(bankLines.firmId, c.firmId), eq(bankLines.id, b.bankLineId))))[0]?.clientId;
    await lockClient(tx, clientId);
    const txn = 'transactionId' in b ? (await tx.select().from(transactions).where(and(eq(transactions.firmId, c.firmId), eq(transactions.id, b.transactionId))))[0] : undefined;
    if ('transactionId' in b && !txn) throw new HttpError(404, 'transaction not found');
    if (b.action === 'match') {
      const [line] = await tx.select().from(bankLines).where(and(eq(bankLines.firmId, c.firmId), eq(bankLines.id, b.bankLineId)));
      if (!line) throw new HttpError(404, 'bank line not found');
      if (line.matchState === 'matched' && line.transactionId !== b.transactionId) {
        await tx.update(transactions).set({ reconState: 'unmatched', bankLineId: null, reconConfidence: null }).where(eq(transactions.id, line.transactionId!));
      }
      // The payment now has its proof: the line's own statement entry steps aside first (an invoice keeps it: it is paid by it).
      if (!['sale', 'purchase', 'sale_return', 'purchase_return'].includes(txn!.billKind ?? '')) await retireStatementEntry(tx, c.firmId, line.id, txn!.id);
      if (txn!.bankLineId && txn!.bankLineId !== line.id) await tx.update(bankLines).set({ matchState: 'unmatched', transactionId: null }).where(eq(bankLines.id, txn!.bankLineId));
      // The bank is the truth for "paid via" unless a person set the account by hand.
      await tx
        .update(transactions)
        .set({ reconState: 'manually_matched', bankLineId: line.id, reconConfidence: 'manual', reconNote: null, ...(line.bankAccountId && txn!.accountSource !== 'manual' ? { accountId: line.bankAccountId, accountSource: 'bank_match' as const } : {}) })
        .where(eq(transactions.id, txn!.id));
      await tx.update(bankLines).set({ matchState: 'matched', transactionId: txn!.id }).where(eq(bankLines.id, line.id));
    } else if (b.action === 'unmatch') {
      if (txn!.bankLineId) await tx.update(bankLines).set({ matchState: 'unmatched', transactionId: null }).where(eq(bankLines.id, txn!.bankLineId));
      await tx.update(transactions).set({ reconState: 'unmatched', bankLineId: null, reconConfidence: null }).where(eq(transactions.id, txn!.id));
    } else if (b.action === 'accept') {
      await tx.update(transactions).set({ reconState: 'manually_matched', reconNote: b.note, reconConfidence: 'accepted' }).where(eq(transactions.id, txn!.id));
    } else if (b.action === 'ignore_line') {
      const r = await tx.update(bankLines).set({ matchState: 'ignored', ignoreReason: b.reason ?? 'no_proof_needed' }).where(and(eq(bankLines.firmId, c.firmId), eq(bankLines.id, b.bankLineId))).returning({ id: bankLines.id });
      if (!r.length) throw new HttpError(404, 'bank line not found');
    } else {
      const r = await tx.update(bankLines).set({ matchState: 'unmatched', ignoreReason: null }).where(and(eq(bankLines.firmId, c.firmId), eq(bankLines.id, b.bankLineId), eq(bankLines.matchState, 'ignored'))).returning({ id: bankLines.id });
      if (!r.length) throw new HttpError(404, 'ignored bank line not found');
    }
    await audit(tx, {
      firmId: c.firmId,
      actorUserId: c.user.id,
      action: `recon.${b.action}`,
      entity: 'transactionId' in b ? 'transaction' : 'bank_line',
      entityId: 'transactionId' in b ? b.transactionId : b.bankLineId,
      meta: { ...b, previousState: txn?.reconState ?? null, previousLine: txn?.bankLineId ?? null },
    });
  });
  return Response.json({ ok: true });
});
