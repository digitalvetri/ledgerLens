import { describe, expect, it } from 'vitest';
import {
  EvolutionClient,
  EvolutionError,
  extractGroupMessage,
  extractImageMessage,
  isStatementCaption,
  groupsFromUpsert,
  normalizeEventName,
  ownPhoneFromConnection,
  parseConnectionUpdate,
  parseWebhook,
  phoneFromJid,
  qrFromUpdate,
  type FetchLike,
} from './evolution';

// Recorded live from evoapicloud/evolution-api:v2.3.7 (QR truncated).
const qrWebhook = {
  event: 'qrcode.updated',
  instance: 'll_adr_probe',
  data: {
    qrcode: { instance: 'll_adr_probe', pairingCode: null, code: '2@abc', base64: 'data:image/png;base64,iVBORw0K' },
  },
  destination: 'http://host.docker.internal:3999/hook',
  date_time: '2026-10-28T05:00:08.800Z',
  server_url: 'http://localhost:8080',
  apikey: '5A0C4D2D-8858-4723-98BB-483BEAAB40E0',
};

// Source-verified shape (prepareMessage in whatsapp.baileys.service.ts).
const imageUpsert = (over: Record<string, unknown> = {}, keyOver: Record<string, unknown> = {}) => ({
  key: {
    remoteJid: '120363041234567890@g.us',
    fromMe: false,
    id: '3EB0C767D26A1B2E5F',
    participant: '919876543210@s.whatsapp.net',
    ...keyOver,
  },
  pushName: 'Suresh',
  status: 'DELIVERY_ACK',
  message: {
    imageMessage: {
      url: 'https://mmg.whatsapp.net/v/t62.7118-24/x.enc',
      mimetype: 'image/jpeg',
      caption: 'Inv 2231',
      fileLength: { low: 184320, high: 0, unsigned: true },
      mediaKey: { 0: 1, 1: 2 },
      contextInfo: { stanzaId: 'BOTMSG123', participant: '919800000000@s.whatsapp.net' },
    },
  },
  contextInfo: { stanzaId: 'BOTMSG123' },
  messageType: 'imageMessage',
  messageTimestamp: 1793162640,
  instanceId: 'a0d7bd0f',
  source: 'android',
  ...over,
});

describe('webhook parsing', () => {
  it('normalizes every event-name variant', () => {
    expect(normalizeEventName('messages.upsert')).toBe('MESSAGES_UPSERT');
    expect(normalizeEventName('MESSAGES_UPSERT')).toBe('MESSAGES_UPSERT');
    expect(normalizeEventName('connection-update')).toBe('CONNECTION_UPDATE');
    expect(normalizeEventName('groups.upsert')).toBe('GROUPS_UPSERT');
    expect(normalizeEventName('presence.update')).toBe('other');
  });

  it('parses the recorded qrcode.updated envelope', () => {
    const e = parseWebhook(qrWebhook)!;
    expect(e).toMatchObject({ event: 'QRCODE_UPDATED', instance: 'll_adr_probe', sender: null });
    expect(qrFromUpdate(e.data)).toBe('data:image/png;base64,iVBORw0K');
    expect(qrFromUpdate({ message: 'QR code limit reached, please login again', statusCode: 500 })).toBeNull();
  });

  it('rejects non-envelopes', () => {
    expect(parseWebhook(null)).toBeNull();
    expect(parseWebhook({ data: {} })).toBeNull();
  });

  it('extracts a group image message with phone participant', () => {
    const m = extractImageMessage(imageUpsert())!;
    expect(m).toMatchObject({
      messageId: '3EB0C767D26A1B2E5F',
      groupJid: '120363041234567890@g.us',
      participantJid: '919876543210@s.whatsapp.net',
      participantPhoneJid: '919876543210@s.whatsapp.net',
      pushName: 'Suresh',
      caption: 'Inv 2231',
      mimetype: 'image/jpeg',
      fileLength: 184320,
      quotedStanzaId: 'BOTMSG123',
    });
    expect(m.timestamp.toISOString()).toBe('2026-10-28T04:44:00.000Z');
    expect(m.raw.key.id).toBe('3EB0C767D26A1B2E5F');
    expect(phoneFromJid(m.participantPhoneJid)).toBe('+919876543210');
  });

  it('@lid participant: uses participantAlt when present, never guesses otherwise', () => {
    const withAlt = extractImageMessage(
      imageUpsert({}, { participant: '123456789012345@lid', participantAlt: '919811112222@s.whatsapp.net' }),
    )!;
    expect(withAlt.participantJid).toBe('123456789012345@lid');
    expect(withAlt.participantPhoneJid).toBe('919811112222@s.whatsapp.net');
    const hidden = extractImageMessage(imageUpsert({}, { participant: '123456789012345@lid' }))!;
    expect(hidden.participantPhoneJid).toBeNull();
    expect(phoneFromJid(hidden.participantJid)).toBeNull();
    expect(hidden.pushName).toBe('Suresh');
  });

  it('ignores fromMe, non-group and non-image messages', () => {
    expect(extractImageMessage(imageUpsert({}, { fromMe: true }))).toBeNull();
    expect(extractImageMessage(imageUpsert({}, { remoteJid: '919876543210@s.whatsapp.net' }))).toBeNull();
    expect(extractImageMessage(imageUpsert({ message: { conversation: 'hello' }, messageType: 'conversation' }))).toBeNull();
    expect(extractImageMessage(undefined)).toBeNull();
  });

  it('parses connection.update and the linked phone', () => {
    const open = {
      instance: 'firm_x',
      wuid: '919876500210@s.whatsapp.net',
      profileName: 'LL Bot',
      profilePictureUrl: null,
      state: 'open',
      statusReason: 200,
    };
    expect(parseConnectionUpdate(open)).toMatchObject({ state: 'open', statusReason: 200 });
    expect(ownPhoneFromConnection(open)).toBe('+919876500210');
    expect(parseConnectionUpdate({ instance: 'firm_x', state: 'close', statusReason: 401 }).state).toBe('close');
    expect(ownPhoneFromConnection({ state: 'connecting' })).toBeNull();
    expect(ownPhoneFromConnection({ state: 'open' }, '919876500210@s.whatsapp.net')).toBe('+919876500210');
  });

  it('parses groups.upsert', () => {
    expect(groupsFromUpsert([{ id: '1203@g.us', subject: 'Ravi Textiles – Accounts', size: 4 }, { id: 'x' }])).toEqual([
      { id: '1203@g.us', subject: 'Ravi Textiles – Accounts' },
    ]);
  });
});

function fakeFetch(responses: Record<string, { status?: number; body: unknown }>) {
  const calls: { url: string; init?: RequestInit; body?: unknown }[] = [];
  const f: FetchLike = async (url, init) => {
    calls.push({ url, init, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const path = new URL(url).pathname;
    const r = responses[`${init?.method ?? 'GET'} ${path}`];
    if (!r) return new Response('not found', { status: 404 });
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200 });
  };
  return { f, calls };
}

describe('EvolutionClient', () => {
  it('sends the apikey header and the nested webhook body with x-ll-secret', async () => {
    const { f, calls } = fakeFetch({ 'POST /webhook/set/firm_a': { status: 201, body: { id: 'w1' } } });
    const c = new EvolutionClient({ baseUrl: 'http://evo:8080/', apiKey: 'k1', fetch: f });
    await c.setWebhook('firm_a', { url: 'https://app/api/webhooks/evolution/c1', secret: 's3cret' });
    expect(calls[0]!.url).toBe('http://evo:8080/webhook/set/firm_a');
    expect((calls[0]!.init!.headers as Record<string, string>).apikey).toBe('k1');
    expect(calls[0]!.body).toEqual({
      webhook: {
        enabled: true,
        url: 'https://app/api/webhooks/evolution/c1',
        headers: { 'x-ll-secret': 's3cret' },
        byEvents: false,
        base64: false,
        events: ['QRCODE_UPDATED', 'CONNECTION_UPDATE', 'MESSAGES_UPSERT', 'MESSAGES_EDITED', 'GROUPS_UPSERT'],
      },
    });
  });

  it('create + connect + state', async () => {
    const { f, calls } = fakeFetch({
      'POST /instance/create': {
        status: 201,
        body: {
          instance: { instanceName: 'p', instanceId: 'i', integration: 'WHATSAPP-BAILEYS', status: 'connecting' },
          hash: 'H',
          qrcode: { pairingCode: null, code: '2@x', base64: 'data:image/png;base64,AA', count: 1 },
        },
      },
      'GET /instance/connect/p': { body: { pairingCode: null, code: '2@y', base64: 'data:image/png;base64,BB', count: 2 } },
      'GET /instance/connectionState/p': { body: { instance: { instanceName: 'p', state: 'connecting' } } },
    });
    const c = new EvolutionClient({ baseUrl: 'http://evo', apiKey: 'k', fetch: f });
    expect((await c.createInstance('p')).hash).toBe('H');
    expect(calls[0]!.body).toEqual({ instanceName: 'p', qrcode: true, integration: 'WHATSAPP-BAILEYS' });
    expect((await c.connect('p')).base64).toBe('data:image/png;base64,BB');
    expect(await c.connectionState('p')).toBe('connecting');
  });

  it('downloads media with the full {key, message}', async () => {
    const { f, calls } = fakeFetch({
      'POST /chat/getBase64FromMediaMessage/p': { status: 201, body: { mediaType: 'imageMessage', mimetype: 'image/jpeg', base64: '/9j/4AAQ' } },
    });
    const c = new EvolutionClient({ baseUrl: 'http://evo', apiKey: 'k', fetch: f });
    const m = extractImageMessage(imageUpsert())!;
    expect(await c.getBase64FromMediaMessage('p', m.raw)).toEqual({ base64: '/9j/4AAQ', mimetype: 'image/jpeg' });
    expect(calls[0]!.body).toMatchObject({ message: { key: { id: '3EB0C767D26A1B2E5F' }, message: { imageMessage: {} } }, convertToMp4: false });
  });

  it('sends a quoted reply and a reaction', async () => {
    const { f, calls } = fakeFetch({
      'POST /message/sendText/p': { status: 201, body: { key: { id: 'R1', remoteJid: 'g@g.us', fromMe: true } } },
      'POST /message/sendReaction/p': { status: 201, body: { key: { id: 'R2', remoteJid: 'g@g.us', fromMe: true } } },
    });
    const c = new EvolutionClient({ baseUrl: 'http://evo', apiKey: 'k', fetch: f });
    const m = extractImageMessage(imageUpsert())!;
    const sent = await c.sendText('p', { number: m.groupJid, text: 'UTR not visible', quoted: m.raw });
    expect(sent.key.id).toBe('R1');
    expect(calls[0]!.body).toMatchObject({
      number: '120363041234567890@g.us',
      text: 'UTR not visible',
      quoted: { key: { id: '3EB0C767D26A1B2E5F', participant: '919876543210@s.whatsapp.net' }, message: { imageMessage: {} } },
    });
    await c.sendReaction('p', m.raw.key, '✅');
    expect(calls[1]!.body).toEqual({
      key: { id: '3EB0C767D26A1B2E5F', remoteJid: '120363041234567890@g.us', fromMe: false, participant: '919876543210@s.whatsapp.net' },
      reaction: '✅',
    });
  });

  it('sends a report PDF as a document (sendMedia)', async () => {
    const { f, calls } = fakeFetch({ 'POST /message/sendMedia/p': { status: 201, body: { key: { id: 'M1', remoteJid: 'g@g.us', fromMe: true } } } });
    const c = new EvolutionClient({ baseUrl: 'http://evo', apiKey: 'k', fetch: f });
    const sent = await c.sendMedia('p', { number: 'g@g.us', mediatype: 'document', mimetype: 'application/pdf', base64: 'JVBERi0=', fileName: 'report.pdf', caption: 'Nov report' });
    expect(sent.key.id).toBe('M1');
    expect(calls[0]!.body).toEqual({ number: 'g@g.us', mediatype: 'document', mimetype: 'application/pdf', caption: 'Nov report', media: 'JVBERi0=', fileName: 'report.pdf' });
  });

  it('extractGroupMessage: text, document, wrapper, ignored kinds', () => {
    const base = imageUpsert();
    const withMsg = (message: Record<string, unknown>) => ({ ...base, message });
    expect(extractGroupMessage(withMsg({ conversation: 'tea 40 cash' }))).toMatchObject({ kind: 'text', text: 'tea 40 cash' });
    expect(extractGroupMessage(withMsg({ extendedTextMessage: { text: 'paid 500' } }))).toMatchObject({ kind: 'text', text: 'paid 500' });
    expect(extractGroupMessage(withMsg({ documentMessage: { mimetype: 'application/pdf', fileName: 'a.pdf', fileLength: '10' } }))).toMatchObject({ kind: 'document', fileName: 'a.pdf', mimetype: 'application/pdf', fileLength: 10 });
    expect(extractGroupMessage(withMsg({ documentWithCaptionMessage: { message: { documentMessage: { mimetype: 'text/csv', fileName: 's.csv', caption: 'stmt' } } } }))).toMatchObject({ kind: 'document', caption: 'stmt' });
    expect(extractGroupMessage(withMsg({ documentMessage: { mimetype: 'application/zip', fileName: 'a.zip' } }))).toMatchObject({ kind: 'document', fileName: 'a.zip' });
    expect(extractGroupMessage(withMsg({ documentMessage: { mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', fileName: 'a.docx' } }))).toMatchObject({ kind: 'document', fileName: 'a.docx', unsupported: expect.stringContaining('.docx') });
    expect(extractGroupMessage(withMsg({ stickerMessage: {} }))).toBeNull();
    expect(extractGroupMessage(base)).toMatchObject({ kind: 'image' });
    expect(isStatementCaption('Oct BANK STATEMENT')).toBe(true);
    expect(isStatementCaption('passbook')).toBe(true);
    expect(isStatementCaption('Inv 2231')).toBe(false);
  });

  it('isAdmin matches by phone or lid; inviteCode; groups', async () => {
    const { f } = fakeFetch({
      'GET /group/participants/p': {
        body: {
          participants: [
            { id: '111@lid', phoneNumber: '919800000001@s.whatsapp.net', admin: null },
            { id: '222@lid', phoneNumber: '919876500210@s.whatsapp.net', admin: 'admin' },
          ],
        },
      },
      'GET /group/inviteCode/p': { body: { inviteUrl: 'https://chat.whatsapp.com/AbC', inviteCode: 'AbC' } },
      'GET /group/fetchAllGroups/p': { body: [{ id: '1203@g.us', subject: 'Kovai Traders', size: 5 }] },
    });
    const c = new EvolutionClient({ baseUrl: 'http://evo', apiKey: 'k', fetch: f });
    expect(await c.isAdmin('p', '1203@g.us', '919876500210:3@s.whatsapp.net')).toBe(true);
    expect(await c.isAdmin('p', '1203@g.us', '919800000001@s.whatsapp.net')).toBe(false);
    expect(await c.isAdmin('p', '1203@g.us', '0@s.whatsapp.net', '222@lid')).toBe(true);
    expect(await c.inviteCode('p', '1203@g.us')).toBe('AbC');
    expect((await c.fetchAllGroups('p'))[0]!.subject).toBe('Kovai Traders');
  });

  it('throws EvolutionError with status and body', async () => {
    const { f } = fakeFetch({
      'POST /chat/getBase64FromMediaMessage/p': {
        status: 400,
        body: { status: 400, error: 'Bad Request', response: { message: ['Message not found'] } },
      },
    });
    const c = new EvolutionClient({ baseUrl: 'http://evo', apiKey: 'k', fetch: f });
    const err = await c.getBase64FromMediaMessage('p', { key: { id: 'x', remoteJid: 'g@g.us', fromMe: false } }).catch((e) => e);
    expect(err).toBeInstanceOf(EvolutionError);
    expect(err.status).toBe(400);
    expect(err.message).toMatch(/Message not found/);
  });
});
