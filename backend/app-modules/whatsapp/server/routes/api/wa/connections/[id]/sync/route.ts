import { z } from 'zod';
import { and, eq, waConnections } from '@ledgerlens/db';
import { syncGroups } from '@ledgerlens/server';
import { apiFirm, HttpError, route } from '../../../../../../../../shared/server/context';

export const POST = route(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const c = await apiFirm('manage_groups');
  const body = z.object({ autoCreateClients: z.boolean().optional() }).parse(await req.json().catch(() => ({})));
  const [row] = await c.db((tx) => tx.select({ id: waConnections.id, status: waConnections.status }).from(waConnections).where(and(eq(waConnections.id, id), eq(waConnections.firmId, c.firmId))));
  if (!row) throw new HttpError(404, 'not found');
  if (row.status !== 'connected') throw new HttpError(409, 'WhatsApp is not connected');
  return Response.json(await syncGroups(c.firmId, id, { autoCreateClients: body.autoCreateClients }));
});
