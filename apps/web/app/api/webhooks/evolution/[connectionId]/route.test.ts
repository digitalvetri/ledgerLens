/** Gate 2.4–2.6: idempotency, ignore rules, secret check — against the real route handler + DB. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encryptSecret } from '@ledgerlens/core';
import { captures, closeAppDb, eq, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { POST } from './route';

const SECRET = 'test-webhook-secret-0123456789abcdef';
let firmId: string;
let g: Awaited<ReturnType<typeof makeGroup>>;

const imageEvent = (id: string, jid: string, extra: Record<string, unknown> = {}) => ({
  event: 'messages.upsert',
  instance: 'test',
  data: {
    key: { remoteJid: jid, fromMe: false, id, participant: '919876543210@s.whatsapp.net' },
    pushName: 'Suresh',
    message: { imageMessage: { mimetype: 'image/jpeg', caption: 'Inv 2231', fileLength: '84512' } },
    messageTimestamp: 1793180640,
    ...extra,
  },
});
const call = (body: unknown, secret = SECRET, connectionId = g.connectionId) =>
  POST(new Request(`http://localhost/api/webhooks/evolution/${connectionId}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ll-secret': secret }, body: JSON.stringify(body) }), { params: Promise.resolve({ connectionId }) });

beforeAll(async () => {
  ({ firmId } = await makeFirm());
  g = await makeGroup(firmId, { webhookSecretEnc: encryptSecret(SECRET, process.env.ENCRYPTION_KEY!) });
});
afterAll(() => closeAppDb());

describe('evolution webhook', () => {
  it('wrong secret → 401 (Gate 2.6)', async () => {
    const r = await call(imageEvent('X1', g.groupJid), 'wrong-secret');
    console.log('wrong secret →', r.status);
    expect(r.status).toBe(401);
  });

  it('same webhook replayed twice → one capture row (Gate 2.4)', async () => {
    const ev = imageEvent('3EB0IDEMPOTENT01', g.groupJid);
    const t0 = performance.now();
    const first = await (await call(ev)).json();
    const ms = Math.round(performance.now() - t0);
    const second = await (await call(ev)).json();
    console.log('first delivery →', first, `(${ms} ms)`);
    console.log('replay        →', second);
    const rows = await withFirm(firmId, (tx) => tx.select({ id: captures.id, status: captures.status }).from(captures).where(eq(captures.waMessageId, '3EB0IDEMPOTENT01')));
    console.log('capture rows for wa_message_id 3EB0IDEMPOTENT01:', rows.length);
    expect(first.captureId).toBeTruthy();
    expect(second).toMatchObject({ duplicate: true });
    expect(rows).toHaveLength(1);
  });

  it('unmapped group, text message and fromMe are ignored (Gate 2.5)', async () => {
    const unmapped = await (await call(imageEvent('X2', '120363999999999999@g.us'))).json();
    const text = await (await call({ ...imageEvent('X3', g.groupJid), data: { ...imageEvent('X3', g.groupJid).data, message: { conversation: 'hello' } } })).json();
    const fromMe = await (await call({ ...imageEvent('X4', g.groupJid), data: { ...imageEvent('X4', g.groupJid).data, key: { remoteJid: g.groupJid, fromMe: true, id: 'X4' } } })).json();
    const dm = await (await call(imageEvent('X5', '919876543210@s.whatsapp.net'))).json();
    console.log('unmapped group →', unmapped, '\ntext message   →', text, '\nfromMe         →', fromMe, '\ndirect message →', dm);
    expect(unmapped.ignored).toBe('group_not_mapped');
    expect(text.ignored).toBe('not_group_image');
    expect(fromMe.ignored).toBe('not_group_image');
    expect(dm.ignored).toBe('not_group_image');
  });

  it('@lid sender → sender_phone null, name kept', async () => {
    const ev = imageEvent('3EB0LIDSENDER001', g.groupJid);
    (ev.data.key as Record<string, unknown>).participant = '187236548923@lid';
    const r = await (await call(ev)).json();
    const [row] = await withFirm(firmId, (tx) => tx.select().from(captures).where(eq(captures.id, r.captureId)));
    expect(row!.senderPhone).toBeNull();
    expect(row!.senderName).toBe('Suresh');
  });
});
