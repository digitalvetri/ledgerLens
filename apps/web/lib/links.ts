import 'server-only';
import { and, eq, system, transactions, withFirm } from '@ledgerlens/db';

/**
 * Finds which of the user's firms owns a transaction (by id or per-firm short id). Each lookup runs under that
 * firm's RLS context, so a user can never resolve another firm's record — callers return 404 when null.
 */
export async function findTxnFirm(userId: string, by: { id?: string; shortId?: string }, preferFirmId?: string) {
  const ms = await system.userMemberships(userId);
  const ordered = [...ms].sort((a, b) => (a.firm_id === preferFirmId ? -1 : b.firm_id === preferFirmId ? 1 : 0));
  for (const m of ordered) {
    const row = await withFirm(m.firm_id, async (tx) => {
      const where = by.id ? eq(transactions.id, by.id) : eq(transactions.shortId, by.shortId!);
      const [r] = await tx.select({ id: transactions.id, captureId: transactions.captureId }).from(transactions).where(and(eq(transactions.firmId, m.firm_id), where));
      return r;
    });
    if (row) return { firmId: m.firm_id, ...row };
  }
  return null;
}
