import { randomUUID } from 'node:crypto';
import { and, captures, clients, eq } from '@ledgerlens/db';
import { audit, enqueue } from '@ledgerlens/server';
import { maskRawMessage, statedPasswords } from '@ledgerlens/core/file-password';
import { rememberFilePassword, retryLockedFiles } from '@ledgerlens/server/file-passwords';
import { apiFirm, HttpError, route } from '../../../../../../shared/server/context';

const MAX_MESSAGE = 2000;

/**
 * A message typed for a client in the app ("paid Ravi 5000 cash for rent", "SBI balance 45,000") — read exactly like
 * the same words sent in the client's WhatsApp group: an entry, a bank / balance, or chat.
 */
export const POST = route(async (req: Request) => {
  const c = await apiFirm('review');
  const b = (await req.json().catch(() => ({}))) as { clientId?: unknown; text?: unknown };
  const clientId = String(b.clientId ?? '');
  const text = String(b.text ?? '').trim();
  if (!/^[0-9a-f-]{36}$/.test(clientId)) throw new HttpError(400, 'clientId required');
  if (!text) throw new HttpError(400, 'Type a message');
  if (text.length > MAX_MESSAGE) throw new HttpError(400, 'The message is too long');
  const [cl] = await c.db((tx) => tx.select({ id: clients.id }).from(clients).where(and(eq(clients.firmId, c.firmId), eq(clients.id, clientId))));
  if (!cl) throw new HttpError(404, 'client not found');

  const id = randomUUID();
  const said = statedPasswords(text);
  await c.db(async (tx) => {
    await tx.insert(captures).values({
      id,
      firmId: c.firmId,
      clientId,
      clientGroupId: null,
      waMessageId: `MSG-${id}`,
      senderName: c.user.name ? `${c.user.name} (typed in the app)` : 'Typed in the app',
      messageTs: new Date(),
      kind: 'text',
      textBody: said.masked,
      rawMessage: maskRawMessage({ typed: { by: c.user.id } }),
      status: 'queued',
    });
    for (const p of said.passwords) await rememberFilePassword(tx, clientId, p);
    await audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: 'capture.message', entity: 'capture', entityId: id, meta: { clientId } });
  });
  if (said.passwords.length) await retryLockedFiles(c.firmId, clientId);
  await enqueue('parse-text', { firmId: c.firmId, captureId: id }, { jobId: `text-${id}`, attempts: 3 });
  return Response.json({ id }, { status: 201 });
});
