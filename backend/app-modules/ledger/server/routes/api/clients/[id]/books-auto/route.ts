import { z } from 'zod';
import { and, clients, eq } from '@ledgerlens/db';
import { audit, scheduleBooksSync } from '@ledgerlens/server';
import { apiFirm, HttpError, route } from '../../../../../../../shared/server/context';

const body = z.object({ on: z.boolean() });

/** Ledger → Books on its own, per client: on (default) posts every Ledger entry into the client's Books company. */
export const POST = route(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const c = await apiFirm('manage_clients');
  const { on } = body.parse(await req.json());
  await c.db(async (tx) => {
    const [row] = await tx.update(clients).set({ booksAutoPost: on }).where(and(eq(clients.firmId, c.firmId), eq(clients.id, id))).returning({ id: clients.id });
    if (!row) throw new HttpError(404, 'not found');
    await audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: on ? 'client.books_auto_on' : 'client.books_auto_off', entity: 'client', entityId: id, meta: {} });
  });
  // Turned on: whatever is waiting goes across now.
  if (on) await scheduleBooksSync(c.firmId, id, 'auto-post turned on');
  return Response.json({ ok: true, on });
});
