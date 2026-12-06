import { apiFirm, HttpError, route } from '../../../../../../shared/server/context';
import { loadBankMatch, loadProofs, loadHistory, loadTxn } from '../../../../transactions';
import { editTransaction } from '../../../../txn-actions';
import { eq, transactions } from '@ledgerlens/db';

type Ctx = { params: Promise<{ id: string }> };

export const GET = route(async (_req: Request, { params }: Ctx) => {
  const { id } = await params;
  const c = await apiFirm('read');
  const out = await c.db(async (tx) => {
    const t = await loadTxn(tx, c.firmId, id);
    if (!t) return null;
    const [row] = await tx.select({ lineId: transactions.bankLineId }).from(transactions).where(eq(transactions.id, id));
    return { txn: t, history: await loadHistory(tx, c.firmId, id), bank: await loadBankMatch(tx, row?.lineId ?? null), proofs: await loadProofs(tx, id) };
  });
  if (!out) throw new HttpError(404, 'not found');
  return Response.json(out);
});

export const PATCH = route(async (req: Request, { params }: Ctx) => {
  const { id } = await params;
  const c = await apiFirm('review');
  return Response.json(await editTransaction(c, id, await req.json()));
});
