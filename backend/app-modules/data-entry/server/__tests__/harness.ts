/**
 * Test harness for the AuditOS Data entry tests (stands in for AuditOS's createApp().listen + signToken + ws-harness).
 *
 * A real LedgerLens firm (testkit makeFirm) with one member per role. `api()` sends a request through the same
 * code path the /api/data-entry route uses (lib/dispatch.ts) inside the same firm-scoped transaction (withFirm +
 * RLS); only the cookie sign-in is skipped. `prisma` is the same Prisma-style layer the services use, each call
 * run in its own firm-scoped transaction, so the tests read the database the way AuditOS's did.
 */
import { clients, memberships, withFirm, type Tx } from '@ledgerlens/db';
import { makeFirm, makeUser } from '@ledgerlens/db/testkit';
import type { Role } from '../../../shared/server/rbac';
import type { Session } from '../lib/auth';
import { knownError, PREFIX, runRoutes, toReq } from '../lib/dispatch';
import { prisma as layer, runWithDb } from '../lib/prisma';

export interface Member { userId: string; role: Role; session: Session }
export interface ApiResult { status: number; body: any } // eslint-disable-line @typescript-eslint/no-explicit-any -- test assertions read any shape

export interface Harness {
  firmId: string;
  owner: Member;
  /** A member of this firm with the given role. */
  member(role: Role): Promise<Member>;
  /** Calls /api/data-entry{path} as `as` (default: the owner). The path may start with /api/bookkeeping (AuditOS). */
  api(path: string, opts?: { method?: string; body?: unknown; as?: Member }): Promise<ApiResult>;
  /** The Prisma-style data layer, scoped to this firm. */
  prisma: typeof layer;
  /** Runs `fn` (e.g. a service called directly) inside this firm's database scope, as the owner. */
  run<T>(fn: () => Promise<T>): Promise<T>;
  /** A LedgerLens client of this firm (AuditOS: a Client a member is assigned to). */
  client(name?: string): Promise<{ id: string }>;
}

export async function startHarness(): Promise<Harness> {
  const { firmId, ownerId } = await makeFirm();
  const session = (userId: string, role: Role): Session => ({ userId, firmId, role, impersonating: false });
  const owner: Member = { userId: ownerId, role: 'owner', session: session(ownerId, 'owner') };

  const inFirm = <T,>(userId: string, fn: (tx: Tx) => Promise<T>) => withFirm(firmId, fn, { userId });

  async function member(role: Role): Promise<Member> {
    const u = await makeUser(`DE ${role}`);
    await inFirm(ownerId, (tx) => tx.insert(memberships).values({ firmId, userId: u.id, role, status: 'active' }));
    return { userId: u.id, role, session: session(u.id, role) };
  }

  async function api(path: string, opts: { method?: string; body?: unknown; as?: Member } = {}): Promise<ApiResult> {
    const who = opts.as ?? owner;
    const url = `http://test.local${PREFIX}${path.replace(/^\/api\/(bookkeeping|data-entry)/, '')}`;
    const request = new Request(url, {
      method: opts.method ?? 'GET',
      headers: opts.body !== undefined ? { 'content-type': 'application/json' } : {},
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    let res: Response;
    try {
      const req = await toReq(request, who.session, '127.0.0.1');
      res = req instanceof Response ? req : await inFirm(who.userId, (tx) => runRoutes(tx, req));
      if (!(req instanceof Response)) for (const fn of req.afterCommit ?? []) await fn();
    } catch (e) {
      const known = knownError(e);
      if (!known) throw e;
      res = known;
    }
    const text = await res.text();
    let body: unknown;
    try { body = text ? JSON.parse(text) : null; } catch { body = text; }
    return { status: res.status, body };
  }

  // Every delegate call runs in its own firm-scoped transaction, as the owner.
  const prisma = new Proxy(layer, {
    get(target, model: string) {
      const delegate = (target as unknown as Record<string, unknown>)[model];
      if (!delegate || typeof delegate !== 'object') return delegate;
      return new Proxy(delegate as Record<string, unknown>, {
        get(d, method: string) {
          const fn = d[method];
          if (typeof fn !== 'function') return fn;
          return (...args: unknown[]) => inFirm(ownerId, (tx) => runWithDb({ tx, firmId, userId: ownerId }, () => (fn as (...a: unknown[]) => Promise<unknown>).apply(d, args)));
        },
      });
    },
  });

  const run = <T,>(fn: () => Promise<T>) => inFirm(ownerId, (tx) => runWithDb({ tx, firmId, userId: ownerId }, fn));
  const client = async (name = uid('Client')) =>
    inFirm(ownerId, async (tx) => (await tx.insert(clients).values({ firmId, name }).returning({ id: clients.id }))[0]!);

  return { firmId, owner, member, api, prisma, run, client };
}

/** Unique-ish label, as AuditOS's helpers.uid. */
export const uid = (prefix = 'x') => `${prefix}-${Math.random().toString(36).slice(2, 8)}`;
