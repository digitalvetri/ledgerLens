import { z } from 'zod';
import { and, eq, transactions } from '@ledgerlens/db';
import { scheduleRetally, splitProof } from '@ledgerlens/server';
import { apiFirm, HttpError, route } from '../../../../../../../shared/server/context';

const body = z.object({ captureId: z.string().uuid() });

/** "Split this proof into its own entry" — undoes a merge (audited). The new entry goes to Review. */
export const POST = route(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const c = await apiFirm('review');
  const { captureId } = body.parse(await req.json());
  return Response.json(
    await c.db(async (tx) => {
      const [t] = await tx.select({ clientId: transactions.clientId, txnAt: transactions.txnAt }).from(transactions).where(and(eq(transactions.firmId, c.firmId), eq(transactions.id, id)));
      if (!t) throw new HttpError(404, 'not found');
      try {
        const newId = await splitProof(tx, { firmId: c.firmId, entryId: id, captureId, actor: c.user.id });
        await scheduleRetally(tx, c.firmId, t.clientId, t.txnAt, 'split');
        return { ok: true, newEntryId: newId };
      } catch (e) {
        throw new HttpError(400, (e as Error).message);
      }
    }),
  );
});
