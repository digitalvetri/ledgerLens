import { and, eq, waConnections } from '@ledgerlens/db';
import { evolution } from '@ledgerlens/server';
import { apiFirm, HttpError, route } from '@/lib/context';

/** Re-request a QR (e.g. after the 30-try limit or a disconnect). */
export const POST = route(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const c = await apiFirm('manage_whatsapp');
  const [row] = await c.db((tx) => tx.select().from(waConnections).where(and(eq(waConnections.id, id), eq(waConnections.firmId, c.firmId))));
  if (!row) throw new HttpError(404, 'not found');
  const qr = (await evolution().connect(row.evolutionInstance)).base64 ?? null;
  await c.db((tx) => tx.update(waConnections).set({ lastQr: qr, status: 'pending_qr' }).where(eq(waConnections.id, id)));
  return Response.json({ qr });
});
