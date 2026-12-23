/** Gate 2.4–2.6: idempotency, ignore rules, secret check — against the real route handler + DB. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encryptSecret } from '@ledgerlens/core';
import { captures, clients, closeAppDb, eq, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { clientFilePasswords } from '@ledgerlens/server/file-passwords';
import { markAppSending } from '@ledgerlens/server';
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

  it('unmapped group and direct messages are ignored; group text and the firm\'s own messages are captured (Gate 2.5)', async () => {
    const unmapped = await (await call(imageEvent('X2', '120363999999999999@g.us'))).json();
    const text = await (await call({ ...imageEvent('X3', g.groupJid), data: { ...imageEvent('X3', g.groupJid).data, message: { conversation: 'hello' } } })).json();
    const fromMe = await (await call({ ...imageEvent('X4', g.groupJid), data: { ...imageEvent('X4', g.groupJid).data, key: { remoteJid: g.groupJid, fromMe: true, id: 'X4' } } })).json();
    const dm = await (await call(imageEvent('X5', '919876543210@s.whatsapp.net'))).json();
    console.log('unmapped group →', unmapped, '\ntext message   →', text, '\nfromMe         →', fromMe, '\ndirect message →', dm);
    expect(unmapped.ignored).toBe('group_not_mapped');
    // Books & Tally (§5.1): group text messages are now captured (kind=text) and parsed by rules in the worker.
    expect(text.captureId).toBeTruthy();
    // The firm's own number is read too; its sender is the connected number.
    expect(fromMe.captureId).toBeTruthy();
    const [own] = await withFirm(firmId, (tx) => tx.select().from(captures).where(eq(captures.id, fromMe.captureId)));
    expect(own!.senderPhone).toBe('+919800000210');
    expect(dm.ignored).toBe('not_group_message');
  });

  it('a message the app itself sent (report link, Ask in group) is not captured', async () => {
    const text = 'Ravi Textiles: your accounts report\nhttp://x/c/abc';
    await markAppSending(g.groupJid, text);
    const own = (id: string, body: string) => ({ event: 'messages.upsert', instance: 'test', data: { key: { remoteJid: g.groupJid, fromMe: true, id }, message: { conversation: body }, messageTimestamp: 1793180640 } });
    expect(await (await call(own('APP1', text))).json()).toMatchObject({ ignored: 'sent_by_app' });
    expect((await (await call(own('APP2', 'paid 2000 rent cash'))).json()).captureId).toBeTruthy();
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

describe('evolution webhook — text and documents (Books & Tally §5.1)', () => {
  const msgEvent = (id: string, message: Record<string, unknown>) => ({ ...imageEvent(id, g.groupJid), data: { ...imageEvent(id, g.groupJid).data, message } });
  const row = (id: string) => withFirm(firmId, async (tx) => (await tx.select().from(captures).where(eq(captures.waMessageId, id)))[0]);

  it('text (conversation and extendedTextMessage) → capture kind=text, queued for the rules parser', async () => {
    const a = await (await call(msgEvent('T1', { conversation: 'tea 40 cash' }))).json();
    const b = await (await call(msgEvent('T2', { extendedTextMessage: { text: 'paid 500 to Ravi gpay' } }))).json();
    expect(a.captureId && b.captureId).toBeTruthy();
    expect(await row('T1')).toMatchObject({ kind: 'text', textBody: 'tea 40 cash', status: 'queued', imageKey: null });
    expect(await row('T2')).toMatchObject({ kind: 'text', textBody: 'paid 500 to Ravi gpay' });
  });

  it.each([
    ['D1', 'application/pdf', 'nov-stmt.pdf'],
    ['D2', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'hdfc.xlsx'],
    ['D3', 'text/csv', 'sbi.csv'],
    ['D4', 'image/jpeg', 'bill.jpg'],
  ])('document %s (%s) → capture kind=document for ingest-media', async (id, mimetype, fileName) => {
    const r = await (await call(msgEvent(id, { documentMessage: { mimetype, fileName, fileLength: '2048' } }))).json();
    expect(r.captureId).toBeTruthy();
    expect(await row(id)).toMatchObject({ kind: 'document', documentMime: mimetype, documentName: fileName, status: 'received' });
  });

  it('documentWithCaptionMessage wrapper keeps the caption', async () => {
    await call(msgEvent('D5', { documentWithCaptionMessage: { message: { documentMessage: { mimetype: 'application/pdf', fileName: 'x.pdf', caption: 'bank statement oct' } } } }));
    expect(await row('D5')).toMatchObject({ kind: 'document', caption: 'bank statement oct' });
  });

  it('an unsupported document (docx) is kept as a failed capture with its reason — never dropped unseen, never read', async () => {
    const r = await (await call(msgEvent('D6', { documentMessage: { mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', fileName: 'a.docx' } }))).json();
    expect(r.held).toBe('failed');
    expect(r.captureId).toBeTruthy();
  });
});

describe('evolution webhook — edited text message', () => {
  const edit = (id: string, over: Record<string, unknown> = {}) => ({ event: 'messages.edited', instance: 'test', data: { key: { remoteJid: g.groupJid, fromMe: true, id }, type: 'MESSAGE_EDIT', editedMessage: { conversation: 'I paid BNI 20000' }, timestampMs: '1793180700000', ...over } });
  it('finds its capture; unknown messages and deletes are ignored', async () => {
    const ev = imageEvent('EDIT01', g.groupJid);
    const sent = await (await call({ ...ev, data: { ...ev.data, message: { conversation: 'I padi BNI 20000' } } })).json();
    expect(await (await call(edit('EDIT01'))).json()).toMatchObject({ edited: true, captureId: sent.captureId });
    expect(await (await call(edit('NOPE'))).json()).toMatchObject({ ignored: 'edited_message_not_captured' });
    expect(await (await call(edit('EDIT01', { type: 'REVOKE', editedMessage: undefined }))).json()).toMatchObject({ ignored: 'not_text_edit' });
  });
});

describe('a file password sent in the group', () => {
  it('is kept encrypted with the client and hidden in the saved message', async () => {
    const id = `PW-${Date.now()}`;
    await call({ event: 'messages.upsert', instance: 'test', data: { key: { remoteJid: g.groupJid, fromMe: false, id, participant: '919876543210@s.whatsapp.net' }, pushName: 'Suresh', message: { conversation: 'Password RAVI7788' }, messageTimestamp: 1793180640 } });
    const [c] = await withFirm(firmId, (tx) => tx.select().from(captures).where(eq(captures.waMessageId, id)));
    expect(c!.textBody).toBe('Password ••••');
    expect(JSON.stringify(c)).not.toContain('RAVI7788');
    const [cl] = await withFirm(firmId, (tx) => tx.select().from(clients).where(eq(clients.id, g.clientId)));
    expect(JSON.stringify(cl)).not.toContain('RAVI7788');
    expect(await withFirm(firmId, (tx) => clientFilePasswords(tx, g.clientId))).toContain('RAVI7788');
  });
});
