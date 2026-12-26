import { z } from 'zod';
import { apiFirm, HttpError, route } from '../../../../../../../shared/server/context';
import { sendToClientGroup } from '../../../../../../../whatsapp/server/wa-send';
import { loadMissing } from '../../../../../clientMissing';

const isId = (id: string) => /^[0-9a-f-]{36}$/.test(id);

/** What the client still has to send or say. */
export const GET = route(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const c = await apiFirm('read');
  const d = isId(id) ? await loadMissing(c, id) : null;
  if (!d) throw new HttpError(404, 'client not found');
  return Response.json(d);
});

const body = z.object({ text: z.string().trim().min(1).max(12_000), txIds: z.array(z.uuid()).max(2000) });

/**
 * "Send to client": the message a person read (and may have changed) goes to the client's WhatsApp group, once per click.
 * Kept as the same kind of question as "Ask client" on the Ledger, so an answer is put on the bank line it is about.
 */
export const POST = route(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const c = await apiFirm('ask_in_group');
  const b = body.parse(await req.json());
  const d = isId(id) ? await loadMissing(c, id) : null;
  if (!d) throw new HttpError(404, 'client not found');
  const m = d.missing;
  const waiting = new Set([m.suppliers, m.customers, m.which, m.expenses].flatMap((g) => g.flatMap((x) => x.lines)).concat(m.tax, m.cash, m.returned, m.unnamed).map((l) => l.id));
  const txIds = b.txIds.filter((x) => waiting.has(x));
  await sendToClientGroup(c, { clientId: id, text: b.text, action: 'wa.ask_suspense', entity: 'client', entityId: id, meta: { txIds, from: 'missing' } });
  return Response.json({ ok: true, asked: txIds.length });
});
