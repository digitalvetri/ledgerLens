import { and, clients, eq } from '@ledgerlens/db';
import { apiFirm, HttpError, route } from '../../../../../../../shared/server/context';
import { clearClientData, removeClearedFiles } from '../../../../../clear-data';

type Ctx = { params: Promise<{ id: string }> };

/**
 * Clear data: deletes every photo, document, statement, Ledger entry, Books company and export of one client, so its
 * data can be sent again from scratch. The client, its WhatsApp groups and settings stay. The caller must type the
 * client's name to confirm.
 */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const { id } = await params;
  const c = await apiFirm('manage_clients');
  const body = (await req.json().catch(() => ({}))) as { confirm?: unknown };
  const r = await c.db(async (tx) => {
    const [client] = await tx.select({ name: clients.name }).from(clients).where(and(eq(clients.firmId, c.firmId), eq(clients.id, id)));
    if (!client) throw new HttpError(404, 'not found');
    if (typeof body.confirm !== 'string' || body.confirm.trim().toLowerCase() !== client.name.trim().toLowerCase()) {
      throw new HttpError(400, 'Type the client name exactly to confirm');
    }
    return clearClientData(tx, c.firmId, id, c.user.id);
  });
  await removeClearedFiles(id, r.fileKeys);
  return Response.json({ ok: true, cleared: r.counts });
});
