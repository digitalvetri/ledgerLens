import { z } from 'zod';
import type { WaMessage } from '@ledgerlens/core/evolution';
import { and, captures, clientGroups, eq, transactions, waConnections } from '@ledgerlens/db';
import { audit, evolution, markAppSending, rateLimit } from '@ledgerlens/server';
import { apiFirm, HttpError, route } from '../../../../../../../shared/server/context';

/**
 * "Ask in group" (§11.4): a manual, human-clicked reply in the original group quoting the screenshot.
 * Rate-limited to 20 replies per group per day.
 */
export const POST = route(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const c = await apiFirm('ask_in_group');
  const { text } = z.object({ text: z.string().trim().min(2).max(1000) }).parse(await req.json());
  const row = await c.db(async (tx) => {
    const [r] = await tx
      .select({ raw: captures.rawMessage, groupId: clientGroups.id, jid: clientGroups.groupJid, instance: waConnections.evolutionInstance, status: waConnections.status })
      .from(transactions)
      .innerJoin(captures, eq(captures.id, transactions.captureId))
      .innerJoin(clientGroups, eq(clientGroups.id, captures.clientGroupId))
      .innerJoin(waConnections, eq(waConnections.id, clientGroups.waConnectionId))
      .where(and(eq(transactions.firmId, c.firmId), eq(transactions.id, id)));
    return r;
  });
  if (!row) throw new HttpError(404, 'not found');
  if (row.status !== 'connected') throw new HttpError(409, 'WhatsApp is not connected');
  const day = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  if (!(await rateLimit(`ask:${row.groupId}:${day}`, 20, 86_400))) throw new HttpError(429, 'Limit reached: 20 replies per group per day');
  await markAppSending(row.jid, text);
  const sent = await evolution().sendText(row.instance, { number: row.jid, text, quoted: row.raw as WaMessage });
  await c.db((tx) =>
    audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: 'wa.ask_in_group', entity: 'transaction', entityId: id, meta: { text, sentMessageId: sent.key?.id ?? null, groupId: row.groupId } }),
  );
  return Response.json({ ok: true, messageId: sent.key?.id ?? null });
});
