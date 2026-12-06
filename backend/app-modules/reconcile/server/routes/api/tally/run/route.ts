import { z } from 'zod';
import { and, clients, eq } from '@ledgerlens/db';
import { enqueue } from '@ledgerlens/server';
import { apiFirm, HttpError, route } from '../../../../../../shared/server/context';

const body = z.object({ clientId: z.uuid(), from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), accountIds: z.array(z.uuid()).max(20).default([]) });

/** "Run tally": queues the matcher for this client, period and banks. The page refreshes on the `tally` live event. */
export const POST = route(async (req: Request) => {
  const c = await apiFirm('reconcile');
  const b = body.parse(await req.json());
  if (b.from > b.to) throw new HttpError(400, 'from must be before to');
  const [cl] = await c.db((tx) => tx.select({ id: clients.id }).from(clients).where(and(eq(clients.firmId, c.firmId), eq(clients.id, b.clientId))));
  if (!cl) throw new HttpError(404, 'client not found');
  await enqueue('reconcile', { firmId: c.firmId, clientId: b.clientId, from: b.from, to: b.to, accountIds: b.accountIds, reason: 'manual' }, { jobId: `tally-run-${b.clientId}-${Date.now()}` });
  return Response.json({ ok: true }, { status: 202 });
});
