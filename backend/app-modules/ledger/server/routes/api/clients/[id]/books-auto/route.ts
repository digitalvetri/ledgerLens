import { z } from 'zod';
import { and, clientDocuments, clients, eq, sql } from '@ledgerlens/db';
import { audit, enqueue, scheduleBooksSync } from '@ledgerlens/server';
import { apiFirm, HttpError, route } from '../../../../../../../shared/server/context';
import { MANUAL_NOTE, notInBooks } from '../../../../../manual';

const body = z.object({ on: z.boolean() });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The switch as it stands, and the Ledger entries that are not in Books yet. */
export const GET = route(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  if (!UUID.test(id)) throw new HttpError(404, 'not found');
  const c = await apiFirm('read');
  const out = await c.db(async (tx) => {
    const [row] = await tx.select({ on: clients.booksAutoPost }).from(clients).where(and(eq(clients.firmId, c.firmId), eq(clients.id, id)));
    return row ? { on: row.on, waiting: await notInBooks(tx, c.firmId, id) } : null;
  });
  if (!out) throw new HttpError(404, 'not found');
  return Response.json(out);
});

/** Ledger → Books on its own, per client: on (default) posts every Ledger entry into the client's Books company. Off = Manual. */
export const POST = route(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const c = await apiFirm('manage_clients');
  const { on } = body.parse(await req.json());
  const waited = await c.db(async (tx) => {
    const [row] = await tx.update(clients).set({ booksAutoPost: on }).where(and(eq(clients.firmId, c.firmId), eq(clients.id, id))).returning({ id: clients.id });
    if (!row) throw new HttpError(404, 'not found');
    await audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: on ? 'client.books_auto_on' : 'client.books_auto_off', entity: 'client', entityId: id, meta: {} });
    // Payroll, opening balances, GST / TDS papers… left out of Books while Manual was on.
    return on
      ? tx.select({ id: clientDocuments.id }).from(clientDocuments)
        .where(and(eq(clientDocuments.firmId, c.firmId), eq(clientDocuments.clientId, id), eq(clientDocuments.status, 'sorted'), sql`position(${MANUAL_NOTE} in coalesce(${clientDocuments.result} ->> 'note', '')) > 0`))
      : [];
  });
  // Turned on: whatever is waiting goes across now, the entries first and then the papers that build on them.
  if (on) {
    await scheduleBooksSync(c.firmId, id, 'auto-post turned on');
    for (const d of waited) await enqueue('document-sort', { firmId: c.firmId, documentId: d.id, enter: true }, { jobId: `doc-${d.id}-auto-${Date.now()}`, delay: 45_000 });
  }
  return Response.json({ ok: true, on });
});
