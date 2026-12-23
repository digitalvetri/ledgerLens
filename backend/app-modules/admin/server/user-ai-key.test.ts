/** One AI key for every User login: saved once by the platform admin, used by all users (new ones too), never by a company. Real database. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { appDb, captures, clients, closeAppDb, createDb, eq, firms, platformSecrets, withFirm } from '@ledgerlens/db';
import { makeFirm } from '@ledgerlens/db/testkit';
import { firmKeys, sharedUserKey } from '@ledgerlens/server';
import { HttpError } from '../../shared/server/context';

const m = vi.hoisted(() => ({ admin: vi.fn(), audit: vi.fn(), verify: vi.fn() }));
vi.mock('./admin', () => ({ apiSuperAdmin: m.admin, platformAudit: m.audit }));
vi.mock('../../settings/server/api-keys', () => ({ verifyAnthropicKey: m.verify, hint: (k: string) => `…${k.slice(-4)}` }));
import { PUT } from './routes/api/admin/user-ai-key/route';

const clear = async () => {
  const { db, close } = createDb(process.env.DATABASE_ADMIN_URL!, { max: 1 });
  await db.delete(platformSecrets);
  await close();
};
const key = (end: string) => `sk-ant-${'x'.repeat(24)}${end}`;
const put = (anthropicKey: string) => PUT(new Request('http://localhost/x', { method: 'PUT', body: JSON.stringify({ anthropicKey }) }));
const keyOf = async (id: string) => (await withFirm(id, (tx) => firmKeys(tx, id))).anthropicKey;

async function business(kind: 'user' | 'firm') {
  const { firmId } = await makeFirm({ name: `Key test ${kind}`, anthropicKeyEnc: null });
  const captureId = await withFirm(firmId, async (tx) => {
    await tx.update(firms).set({ kind }).where(eq(firms.id, firmId));
    const [cl] = await tx.insert(clients).values({ firmId, name: 'Key test' }).returning({ id: clients.id });
    const [c] = await tx.insert(captures).values({ firmId, clientId: cl!.id, waMessageId: randomUUID(), messageTs: new Date(), kind: 'image', status: 'awaiting_key' }).returning({ id: captures.id });
    return c!.id;
  });
  const status = () => withFirm(firmId, async (tx) => (await tx.select({ s: captures.status }).from(captures).where(eq(captures.id, captureId)))[0]!.s);
  return { id: firmId, status };
}

beforeEach(async () => {
  vi.clearAllMocks();
  m.admin.mockResolvedValue({ user: { id: 'admin' } });
  m.verify.mockResolvedValue({ ok: true, detail: 'ok' });
  await clear();
});
afterAll(async () => {
  await clear();
  await closeAppDb();
});

describe('one AI key for all User logins', () => {
  it('serves every user, releases what waited, and leaves companies alone', async () => {
    const [a, b, company] = [await business('user'), await business('user'), await business('firm')];
    expect(await keyOf(a.id)).toBeNull();
    const r = await put(key('AAAA'));
    const body = await r.text();
    expect(r.status).toBe(200);
    expect(JSON.parse(body).released).toBeGreaterThanOrEqual(2);
    expect([await keyOf(a.id), await keyOf(b.id), await keyOf(company.id)]).toEqual([key('AAAA'), key('AAAA'), null]);
    expect([await a.status(), await b.status(), await company.status()]).toEqual(['queued', 'queued', 'awaiting_key']);
    // Someone who joins later has it from the start, and a new key replaces it for everyone.
    const later = await business('user');
    expect(await keyOf(later.id)).toBe(key('AAAA'));
    await put(key('BBBB'));
    expect([await keyOf(a.id), await keyOf(later.id)]).toEqual([key('BBBB'), key('BBBB')]);
    expect(await sharedUserKey()).toMatchObject({ hint: '…BBBB' });
    expect(body + JSON.stringify(m.audit.mock.calls) + (await sharedUserKey())!.enc).not.toContain('sk-ant');
  });
  it('a rejected key, or anyone but the platform admin, changes nothing', async () => {
    m.verify.mockResolvedValue({ ok: false, error: 'Anthropic rejected this key.' });
    expect((await put(key('CCCC'))).status).toBe(400);
    m.verify.mockResolvedValue({ ok: true, detail: 'ok' });
    m.admin.mockRejectedValue(new HttpError(404, 'not found'));
    expect((await put(key('CCCC'))).status).toBe(404);
    expect(await sharedUserKey()).toBeNull();
  });
  it('the app role cannot write the secrets table directly', async () => {
    await expect(appDb().insert(platformSecrets).values({ key: 'x', valueEnc: 'y' })).rejects.toThrow();
  });
});
