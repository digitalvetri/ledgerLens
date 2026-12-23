/**
 * The firm's client page: uploads with a caption per file, and typed messages with no file, on a real database.
 * Jobs go to the test Redis DB, so no worker reads them here.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { captures, clients, closeAppDb, eq, withFirm } from '@ledgerlens/db';
import { makeFirm } from '@ledgerlens/db/testkit';

const state = vi.hoisted(() => ({ firmId: '', userId: '' }));
vi.mock('../../shared/server/context', async (original) => ({
  ...(await original<typeof import('../../shared/server/context')>()),
  apiFirm: async () => ({
    firmId: state.firmId,
    user: { id: state.userId, name: 'Asha' },
    db: <T,>(fn: (tx: Parameters<Parameters<typeof withFirm>[1]>[0]) => Promise<T>) => withFirm(state.firmId, fn, { userId: state.userId }),
  }),
}));

const upload = (await import('./routes/api/captures/upload/route')).POST;
const message = (await import('./routes/api/captures/message/route')).POST;

let clientId: string;
let otherClientId: string;

beforeAll(async () => {
  const addClient = (firmId: string) =>
    withFirm(firmId, async (tx) => (await tx.insert(clients).values({ firmId, name: 'Send Test' }).returning({ id: clients.id }))[0]!.id);
  const other = await makeFirm({ name: 'Other firm' });
  otherClientId = await addClient(other.firmId);
  const mine = await makeFirm({ name: 'Firm send' });
  state.firmId = mine.firmId;
  state.userId = mine.ownerId;
  clientId = await addClient(mine.firmId);
});
afterAll(closeAppDb);

const jpg = (name: string, body = name) => new File([body], name, { type: 'image/jpeg' });
function sendFiles(files: File[], captions: string[] | null, to = clientId) {
  const fd = new FormData();
  fd.set('clientId', to);
  for (const f of files) fd.append('files', f);
  for (const c of captions ?? []) fd.append('captions', c);
  return upload(new Request('http://test/api/captures/upload', { method: 'POST', body: fd }));
}
const sendText = (body: unknown) => message(new Request('http://test/api/captures/message', { method: 'POST', body: JSON.stringify(body) }));
const read = (id: string) => withFirm(state.firmId, async (tx) => (await tx.select().from(captures).where(eq(captures.id, id)))[0]!);

describe('upload with captions', () => {
  it('saves each caption on its own file; a blank one stays empty', async () => {
    const r = await sendFiles([jpg('a.jpg'), jpg('b.jpg')], ['Rent to Ravi 5000', '  ']);
    expect(r.status).toBe(201);
    const { ids } = (await r.json()) as { ids: string[] };
    expect((await read(ids[0]!)).caption).toBe('Rent to Ravi 5000');
    expect((await read(ids[1]!)).caption).toBeNull();
  });
  it('an empty or refused file never moves a caption to another file', async () => {
    const r = await sendFiles([jpg('empty.jpg', ''), new File(['x'], 'notes.txt', { type: 'text/plain' }), jpg('tea.jpg')], ['wrong 1', 'wrong 2', 'Tea 120']);
    const { ids } = (await r.json()) as { ids: string[] };
    expect(ids).toHaveLength(1);
    expect((await read(ids[0]!)).caption).toBe('Tea 120');
  });
  it('still works with no captions at all', async () => {
    const r = await sendFiles([jpg('c.jpg')], null);
    expect(r.status).toBe(201);
    expect((await read(((await r.json()) as { ids: string[] }).ids[0]!)).caption).toBeNull();
  });
});

describe('send a message', () => {
  it('saves the words as a text capture of the client, waiting to be read', async () => {
    const r = await sendText({ clientId, text: '  paid Ravi 5000 cash for rent ' });
    expect(r.status).toBe(201);
    const row = await read(((await r.json()) as { id: string }).id);
    expect(row).toMatchObject({ clientId, kind: 'text', textBody: 'paid Ravi 5000 cash for rent', status: 'queued', clientGroupId: null });
  });
  it('never stores a file password in the message', async () => {
    const r = await sendText({ clientId, text: 'password Secret@4821' });
    const row = await read(((await r.json()) as { id: string }).id);
    expect(JSON.stringify(row)).not.toContain('Secret@4821');
  });
  it('refuses an empty or too long message, a bad client id, and another firm\'s client', async () => {
    expect((await sendText({ clientId, text: '  ' })).status).toBe(400);
    expect((await sendText({ clientId, text: 'x'.repeat(2001) })).status).toBe(400);
    expect((await sendText({ clientId: 'nope', text: 'hi' })).status).toBe(400);
    expect((await sendText({ clientId: otherClientId, text: 'hi' })).status).toBe(404);
    expect((await sendFiles([jpg('d.jpg')], ['x'], otherClientId)).status).toBe(404);
  });
});
