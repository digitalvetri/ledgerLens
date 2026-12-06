import 'server-only';
import { eq, transactions } from '@ledgerlens/db';
import type { FirmContext } from '../../shared/server/context';
import { loadBankMatch, loadHistory, loadProofs, loadTxn } from './transactions';

/** Everything the transaction page shows, or null when the record is not in this firm. */
export async function loadTxnPage(c: FirmContext, id: string) {
  return c.db(async (tx) => {
    const t = await loadTxn(tx, c.firmId, id);
    if (!t) return null;
    const [row] = await tx.select({ lineId: transactions.bankLineId }).from(transactions).where(eq(transactions.id, id));
    return { txn: t, history: await loadHistory(tx, c.firmId, id), bank: await loadBankMatch(tx, row?.lineId ?? null), proofs: await loadProofs(tx, id) };
  });
}
