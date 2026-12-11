/** The client's username and password for their report link: saved encrypted, checked, and a change signs everyone out. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, clients, closeAppDb, eq, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { emails } from '@ledgerlens/server/emails';

const jar = new Map<string, string>();
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (n: string) => (jar.has(n) ? { value: jar.get(n) } : undefined), set: (c: { name: string; value: string }) => jar.set(c.name, c.value) }),
  headers: async () => new Headers(),
}));
import { resolveShare, shareGate } from './share-access';
import { newClientLink } from './client-link';
import { checkPortalLogin, getPortalLogin, portalLoginSchema, setPortalLogin } from './portal-login';
import { POST } from './routes/c/[token]/login/route';
// Books code is outside the strict typecheck, so its route is loaded by a path TypeScript does not follow.
const dashboardRoute: string = '../../data-entry/server/routes/c/[token]/dashboard/route';
const dashboard: (req: Request, c: ReturnType<typeof ctx>) => Promise<Response> = async (req, c) => ((await import(dashboardRoute)) as { GET: typeof dashboard }).GET(req, c);

let firmId: string;
let ownerId: string;
let clientId: string;
let token: string;
const db = <T,>(fn: Parameters<typeof withFirm<T>>[1]) => withFirm(firmId, fn, { userId: ownerId });
const ctx = () => ({ params: Promise.resolve({ token }) });
const signIn = (username: unknown, password: unknown) => POST(new Request('http://x/', { method: 'POST', body: JSON.stringify({ username, password }) }), ctx());
const gate = async () => shareGate((await resolveShare(token))!);
const save = (username: string, password: string) => db((tx) => setPortalLogin(tx, firmId, ownerId, clientId, { username, password }));

beforeAll(async () => {
  ({ firmId, ownerId } = await makeFirm());
  ({ clientId } = await makeGroup(firmId, { clientName: 'Login Co', name: 'Login – Accounts' }));
  token = (await db((tx) => newClientLink(tx, firmId, ownerId, clientId))).url!.split('/c/')[1]!;
});
afterAll(() => closeAppDb());

describe('client login for the report link', () => {
  it('with no login set the link opens as before', async () => {
    expect(await gate()).toBe('open');
    expect((await signIn('a', 'b')).status).toBe(404);
  });

  it('once set, the link and its dashboard ask for it; the password is not stored as typed', async () => {
    await save('ravi', 'first-pass-1');
    expect(await gate()).toBe('login');
    expect(await (await dashboard(new Request('http://x/'), ctx())).text()).toBe('This link is no longer active.');
    const [row] = await db((tx) => tx.select({ enc: clients.portalPasswordEnc }).from(clients).where(and(eq(clients.firmId, firmId), eq(clients.id, clientId))));
    expect(row!.enc).not.toContain('first-pass-1');
    expect(await db((tx) => getPortalLogin(tx, firmId, clientId))).toEqual({ username: 'ravi', password: 'first-pass-1' });
  });

  it('wrong details stay out, the right ones open it (username in any case)', async () => {
    expect((await signIn('ravi', 'wrong-pass-1')).status).toBe(401);
    expect((await signIn('ravi', { x: 1 })).status).toBe(401);
    expect(await gate()).toBe('login');
    expect((await signIn(' Ravi ', 'first-pass-1')).status).toBe(200);
    expect(await gate()).toBe('open');
  });

  it('saving the same login keeps the client signed in; a new password signs them out', async () => {
    await save('ravi', 'first-pass-1');
    expect(await gate()).toBe('open');
    await save('ravi', 'second-pass-2');
    expect(await gate()).toBe('login');
    expect(await db((tx) => checkPortalLogin(tx, firmId, clientId, 'ravi', 'first-pass-1'))).toBe(false);
    expect(await db((tx) => checkPortalLogin(tx, firmId, clientId, 'ravi', 'second-pass-2'))).toBe(true);
  });

  it('repeated tries are locked, even with the right password', async () => {
    for (let i = 0; i < 5; i++) await signIn('ravi', 'nope-nope-nope');
    expect((await signIn('ravi', 'second-pass-2')).status).toBe(429);
  });

  it('the email carries the current login', async () => {
    const login = await db((tx) => getPortalLogin(tx, firmId, clientId));
    const m = await emails.clientReport({ firmName: 'F', clientName: 'Login Co', url: 'http://x/c/t', login });
    expect(m.text).toContain('ravi');
    expect(m.text).toContain('second-pass-2');
    expect(m.html).toContain('second-pass-2');
    expect((await emails.clientReport({ firmName: 'F', clientName: 'C', url: 'http://x', login: null })).text).not.toContain('Password');
  });

  it('short passwords and usernames with spaces are refused', () => {
    expect(portalLoginSchema.safeParse({ username: 'ravi', password: 'short' }).success).toBe(false);
    expect(portalLoginSchema.safeParse({ username: 'ravi k', password: 'long-enough' }).success).toBe(false);
  });
});
