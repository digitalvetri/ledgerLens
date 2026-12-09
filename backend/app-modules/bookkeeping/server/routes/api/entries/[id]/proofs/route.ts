import { and, eq, transactions } from '@ledgerlens/db';
import { apiFirm, HttpError, route } from '../../../../../../../shared/server/context';
import { loadProofs } from '../../../../../../../ledger/server/transactions';

type Ctx = { params: Promise<{ id: string }> };
const UUID = /^[0-9a-f-]{36}$/i;

/** GET /api/entries/[id]/proofs — every proof of one book entry (primary first), for the proof viewer. */
export const GET = route(async (_req: Request, { params }: Ctx) => {
  const { id } = await params;
  if (!UUID.test(id)) throw new HttpError(404, 'not found');
  const c = await apiFirm('read');
  const out = await c.db(async (tx) => {
    const [t] = await tx.select({ id: transactions.id }).from(transactions).where(and(eq(transactions.firmId, c.firmId), eq(transactions.id, id)));
    return t ? loadProofs(tx, id) : null;
  });
  if (!out) throw new HttpError(404, 'not found');
  return Response.json({ proofs: out });
});
