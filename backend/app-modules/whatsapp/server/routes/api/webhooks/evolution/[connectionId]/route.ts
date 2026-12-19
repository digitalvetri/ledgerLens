import { decryptSecret, safeEqual } from '@ledgerlens/core';
import {
  extractGroupMessage,
  extractTextEdit,
  groupsFromUpsert,
  ownPhoneFromConnection,
  parseConnectionUpdate,
  parseWebhook,
  qrFromUpdate,
} from '@ledgerlens/core/evolution';
import { maskRawMessage, statedPasswords } from '@ledgerlens/core/file-password';
import { and, captures, clientGroups, eq, system, waConnections, withFirm } from '@ledgerlens/db';
import { audit, enqueue, isAppSent, logger, publish, rateLimit } from '@ledgerlens/server';
import { rememberFilePassword, retryLockedFiles } from '@ledgerlens/server/file-passwords';
import { senderPhoneFromJid } from '@ledgerlens/core';

export const dynamic = 'force-dynamic';

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_DOCUMENT_BYTES = 20 * 1024 * 1024;
const UUID = /^[0-9a-f-]{36}$/i;

/**
 * Evolution webhook receiver (§7.2). Must answer within 300 ms — only cheap DB work happens here;
 * media download/extraction run in the worker.
 */
export async function POST(req: Request, ctx: { params: Promise<{ connectionId: string }> }) {
  const { connectionId } = await ctx.params;
  const started = performance.now();
  if (!UUID.test(connectionId)) return new Response('unauthorized', { status: 401 });

  const conn = await system.waConnectionLookup(connectionId);
  const given = req.headers.get('x-ll-secret') ?? '';
  // Constant-time compare; an unknown connection still does a compare against a dummy to keep timing flat.
  let expected = 'x'.repeat(48);
  try {
    if (conn) expected = decryptSecret(conn.webhook_secret, process.env.ENCRYPTION_KEY!);
  } catch {
    logger.error({ connectionId }, 'evolution webhook: stored secret cannot be decrypted (key rotated?)');
  }
  if (!safeEqual(given, expected) || !conn) {
    logger.warn({ connectionId }, 'evolution webhook: bad secret');
    return new Response('unauthorized', { status: 401 });
  }
  const firmId = conn.firm_id;
  const ev = parseWebhook(await req.json().catch(() => null));
  if (!ev) return Response.json({ ok: true, ignored: 'unparseable' });

  const log = logger.child({ firmId, connectionId, event: ev.event });
  let result: Record<string, unknown> = { ok: true };

  switch (ev.event) {
    case 'QRCODE_UPDATED': {
      const qr = qrFromUpdate(ev.data);
      await withFirm(firmId, (tx) => tx.update(waConnections).set({ lastQr: qr, status: 'pending_qr' }).where(eq(waConnections.id, connectionId)));
      await publish(firmId, { type: 'wa', connectionId, status: 'pending_qr', qr });
      break;
    }
    case 'CONNECTION_UPDATE': {
      const u = parseConnectionUpdate(ev.data);
      if (u.state === 'open') {
        const phone = ownPhoneFromConnection(ev.data, ev.sender);
        await withFirm(firmId, async (tx) => {
          await tx
            .update(waConnections)
            .set({ status: 'connected', phoneNumber: phone, ownerJid: u.wuid ?? ev.sender ?? null, displayName: u.profileName ?? null, lastSeenAt: new Date(), lastQr: null, disconnectedAt: null })
            .where(eq(waConnections.id, connectionId));
          await audit(tx, { firmId, action: 'wa.connected', entity: 'wa_connection', entityId: connectionId, meta: { phone } });
        });
        await publish(firmId, { type: 'wa', connectionId, status: 'connected', phone });
        await enqueue('group-sync', { firmId, connectionId });
      } else if (u.state === 'close') {
        // statusReason 401/403 from WhatsApp = logged out / restricted (ban).
        const banned = u.statusReason === 403;
        await withFirm(firmId, async (tx) => {
          await tx
            .update(waConnections)
            .set({ status: banned ? 'banned' : 'disconnected', disconnectedAt: new Date() })
            .where(and(eq(waConnections.id, connectionId), eq(waConnections.status, 'connected')));
          await audit(tx, { firmId, action: 'wa.disconnected', entity: 'wa_connection', entityId: connectionId, meta: { reason: u.statusReason } });
        });
        await publish(firmId, { type: 'wa', connectionId, status: banned ? 'banned' : 'disconnected' });
        await enqueue('wa-health', {}, { jobId: `wa-alert-${connectionId}-${Math.floor(Date.now() / 600000)}` });
      }
      break;
    }
    case 'GROUPS_UPSERT': {
      if (groupsFromUpsert(ev.data).length) await enqueue('group-sync', { firmId, connectionId }, { jobId: `gs-${connectionId}-${Math.floor(Date.now() / 30000)}` });
      break;
    }
    case 'MESSAGES_UPSERT': {
      // The firm's own number is read too (it may send bills for the client); only what the app itself sent is skipped.
      const m = extractGroupMessage(ev.data, { fromMe: true });
      if (!m) {
        log.debug('ignored: not an image/text/document message in a group');
        result = { ok: true, ignored: 'not_group_message' };
        break;
      }
      if (m.fromMe && (await isAppSent(m.groupJid, m.kind === 'text' ? m.text : m.caption, m.kind === 'document' ? m.fileName : null))) {
        log.debug('ignored: a message the app sent');
        result = { ok: true, ignored: 'sent_by_app' };
        break;
      }
      // A file that cannot be taken in (too large, a type that cannot be read) is kept as a failed capture with the
      // reason, so it shows in the client's list instead of disappearing.
      const tooLarge = !!m.fileLength && m.fileLength > (m.kind === 'document' ? MAX_DOCUMENT_BYTES : MAX_IMAGE_BYTES);
      const refused = tooLarge ? `The file is larger than ${Math.round((m.kind === 'document' ? MAX_DOCUMENT_BYTES : MAX_IMAGE_BYTES) / 1048576)} MB` : m.kind === 'document' ? (m.unsupported ?? null) : null;
      // "password RAVI0101": kept encrypted with the client for its locked files; the message is saved with it hidden.
      const said = statedPasswords(m.kind === 'text' ? m.text : m.caption);
      const inserted = await withFirm(firmId, async (tx) => {
        const [g] = await tx
          .select({ id: clientGroups.id, clientId: clientGroups.clientId, captureEnabled: clientGroups.captureEnabled })
          .from(clientGroups)
          .where(and(eq(clientGroups.waConnectionId, connectionId), eq(clientGroups.groupJid, m.groupJid)));
        if (!g) return { ignored: 'group_not_mapped' as const };
        if (!g.captureEnabled || !g.clientId) return { ignored: 'capture_disabled' as const };
        // Many messages in one minute: each is still kept; past the limit it is queued with a delay instead of being
        // read at once (never dropped).
        const flooded = !refused && !(await rateLimit(`grp:${g.id}`, 60, 60));
        // The firm's own messages often carry no sender: the connected number is the sender.
        const own = m.fromMe && !m.participantJid
          ? (await tx.select({ jid: waConnections.ownerJid, phone: waConnections.phoneNumber, name: waConnections.displayName }).from(waConnections).where(eq(waConnections.id, connectionId)))[0]
          : undefined;
        const senderJid = m.participantJid ?? own?.jid ?? null;
        const phoneJid = m.participantPhoneJid ?? senderJid;
        const rows = await tx
          .insert(captures)
          .values({
            firmId,
            clientId: g.clientId,
            clientGroupId: g.id,
            waMessageId: m.messageId,
            senderJid,
            senderPhone: senderPhoneFromJid(phoneJid),
            senderName: m.pushName ?? own?.name ?? null,
            messageTs: m.timestamp,
            caption: m.caption == null ? m.caption : said.masked,
            mime: m.mimetype,
            bytes: m.fileLength,
            quotedMessageId: m.quotedStanzaId,
            rawMessage: said.passwords.length ? maskRawMessage(m.raw) : m.raw,
            kind: m.kind,
            textBody: m.kind === 'text' ? said.masked : null,
            documentName: m.kind === 'document' ? m.fileName : null,
            documentMime: m.kind === 'document' ? m.mimetype : null,
            status: refused ? 'failed' : m.kind === 'text' ? 'queued' : 'received',
            error: refused,
          })
          .onConflictDoNothing({ target: [captures.waMessageId, captures.clientGroupId] })
          .returning({ id: captures.id });
        if (rows[0]) for (const p of said.passwords) await rememberFilePassword(tx, g.clientId, p);
        return { captureId: rows[0]?.id ?? null, clientId: g.clientId, hold: !!refused, flooded };
      });
      if (said.passwords.length && 'clientId' in inserted && inserted.clientId && inserted.captureId) {
        const waiting = await retryLockedFiles(firmId, inserted.clientId);
        log.info({ clientId: inserted.clientId, waiting }, 'file password kept for the client');
      }
      if ('ignored' in inserted) {
        log.info({ groupJid: m.groupJid, reason: inserted.ignored }, 'message ignored');
        result = { ok: true, ignored: inserted.ignored };
      } else if (!inserted.captureId) {
        log.info({ messageId: m.messageId }, 'duplicate webhook delivery — no new capture');
        result = { ok: true, duplicate: true };
      } else if (inserted.hold) {
        log.info({ captureId: inserted.captureId, refused }, 'capture kept as failed');
        await publish(firmId, { type: 'capture', captureId: inserted.captureId, status: 'failed' });
        result = { ok: true, captureId: inserted.captureId, held: 'failed' };
      } else {
        // Past the flood limit: the same job, started a little later (2–4 minutes), so a burst is spread out.
        const delay = inserted.flooded ? 120_000 + Math.floor(Math.random() * 120_000) : 0;
        if (m.kind === 'text') await enqueue('parse-text', { firmId, captureId: inserted.captureId }, { jobId: `text-${inserted.captureId}`, attempts: 3, delay });
        else await enqueue('ingest-media', { firmId, captureId: inserted.captureId }, { jobId: `ingest-${inserted.captureId}`, attempts: 5, backoff: { type: 'exponential', delay: 2000 }, delay });
        await publish(firmId, { type: 'capture', captureId: inserted.captureId, status: m.kind === 'text' ? 'queued' : 'received' });
        log.info({ captureId: inserted.captureId, messageId: m.messageId }, 'capture received');
        result = { ok: true, captureId: inserted.captureId };
      }
      break;
    }
    case 'MESSAGES_EDITED': {
      const e = extractTextEdit(ev.data);
      if (!e) {
        result = { ok: true, ignored: 'not_text_edit' };
        break;
      }
      const [c] = await withFirm(firmId, (tx) =>
        tx
          .select({ id: captures.id, clientId: captures.clientId })
          .from(captures)
          .innerJoin(clientGroups, eq(clientGroups.id, captures.clientGroupId))
          .where(and(eq(captures.firmId, firmId), eq(captures.waMessageId, e.messageId), eq(captures.kind, 'text'), eq(clientGroups.waConnectionId, connectionId), eq(clientGroups.groupJid, e.groupJid), eq(clientGroups.captureEnabled, true))),
      );
      if (!c) {
        result = { ok: true, ignored: 'edited_message_not_captured' };
        break;
      }
      const said = statedPasswords(e.text);
      const { clientId } = c;
      if (clientId && said.passwords.length) {
        await withFirm(firmId, async (tx) => { for (const p of said.passwords) await rememberFilePassword(tx, clientId, p); });
        await retryLockedFiles(firmId, clientId);
      }
      await enqueue('parse-text', { firmId, captureId: c.id, editText: said.masked }, { jobId: `textedit-${c.id}-${e.version}`, attempts: 3 });
      log.info({ captureId: c.id }, 'message edit received');
      result = { ok: true, captureId: c.id, edited: true };
      break;
    }
    default:
      result = { ok: true, ignored: ev.rawEvent };
  }
  const ms = Math.round(performance.now() - started);
  return Response.json(result, { headers: { 'server-timing': `app;dur=${ms}` } });
}
