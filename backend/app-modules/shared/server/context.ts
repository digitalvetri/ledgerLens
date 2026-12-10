import 'server-only';
import { cache } from 'react';
import { ZodError } from 'zod';
import { cookies, headers } from 'next/headers';
import { notFound, redirect, unstable_rethrow } from 'next/navigation';
import { appDb, eq, withDbRetry, firms, system, user, withFirm, type Tx, type UserMembership } from '@ledgerlens/db';
import { auth } from '../../auth/server/auth';
import { can, type Action, type Role } from './rbac';
import { env } from './env';

export const FIRM_COOKIE = 'll_firm';
export const IMPERSONATE_COOKIE = 'll_impersonate';

export const getSession = cache(async () => auth.api.getSession({ headers: await headers() }));

/** Approval status straight from the database (sessions cache the user object, so they can be stale). */
export const getApprovalStatus = cache(async (userId: string) => {
  // Retried: after a database restart the first query on a stale pooled connection fails with ECONNRESET.
  const [u] = await withDbRetry(() => appDb().select({ s: user.approvalStatus }).from(user).where(eq(user.id, userId)));
  return u?.s ?? 'pending';
});

/** Platform admin: role 'admin' (managed in /admin/users), or a bootstrap email from SUPERADMIN_EMAILS. */
export const isSuperAdmin = (u: { email?: string | null; role?: string | null } | null | undefined) =>
  !!u && (u.role === 'admin' || (!!u.email && env().SUPERADMIN_EMAILS.includes(u.email.toLowerCase())));

export interface FirmContext {
  user: { id: string; name: string; email: string; image?: string | null; theme?: string | null; twoFactorEnabled?: boolean | null };
  firmId: string;
  role: Role;
  firm: typeof firms.$inferSelect;
  memberships: UserMembership[];
  impersonating: boolean;
  superAdmin: boolean;
  /** Run tenant queries scoped by RLS to this firm. */
  db: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
  can: (a: Action) => boolean;
}

async function resolve(): Promise<FirmContext | { error: 'unauthenticated' | 'no_firm' | 'pending' }> {
  const s = await getSession();
  if (!s) return { error: 'unauthenticated' };
  const superAdmin = isSuperAdmin(s.user);
  // Self-registered accounts wait for platform-admin approval before they can use anything.
  if (!superAdmin && (await getApprovalStatus(s.user.id)) !== 'approved') return { error: 'pending' };
  const jar = await cookies();
  const memberships = await system.userMemberships(s.user.id);
  let firmId: string | undefined;
  let role: Role | undefined;
  let impersonating = false;

  const imp = jar.get(IMPERSONATE_COOKIE)?.value;
  if (superAdmin && imp) {
    firmId = imp;
    role = 'viewer'; // impersonation is always read-only (§14.12)
    impersonating = true;
  } else {
    const wanted = jar.get(FIRM_COOKIE)?.value;
    const m = memberships.find((x) => x.firm_id === wanted) ?? memberships[0];
    if (!m) return { error: 'no_firm' };
    firmId = m.firm_id;
    role = m.role;
  }
  const userId = s.user.id;
  const db = <T,>(fn: (tx: Tx) => Promise<T>) => withFirm(firmId!, fn, { userId });
  const firm = await db(async (tx) => {
    const [f] = await tx.select().from(firms).where(eq(firms.id, firmId!));
    return f ?? null;
  });
  if (!firm) return { error: 'no_firm' };
  const r = role!;
  return {
    user: s.user,
    firmId: firmId!,
    role: r,
    firm,
    memberships,
    impersonating,
    superAdmin,
    db,
    can: (a) => can(r, a),
  };
}

export const getFirmContext = cache(resolve);

/** For pages: redirects to sign-in / onboarding; 404s when the role lacks the action. */
export async function requireFirm(action: Action = 'read', returnTo?: string): Promise<FirmContext> {
  const c = await getFirmContext();
  if ('error' in c) {
    if (c.error === 'unauthenticated') redirect(`/sign-in${returnTo ? `?next=${encodeURIComponent(returnTo)}` : ''}`);
    if (c.error === 'pending') redirect('/pending');
    // Platform admins are not part of any customer organization: their home is the admin area.
    const s = await getSession();
    redirect(isSuperAdmin(s?.user) ? '/admin' : '/onboarding');
  }
  if (!c.can(action)) notFound();
  return c;
}

export class HttpError extends Error {
  constructor(public status: number, message: string, public body?: Record<string, unknown>) {
    super(message);
  }
}

/** For route handlers / server actions: throws HttpError instead of redirecting. */
export async function apiFirm(action: Action = 'read'): Promise<FirmContext> {
  const c = await getFirmContext();
  if ('error' in c) throw new HttpError(c.error === 'unauthenticated' ? 401 : 403, c.error === 'pending' ? 'Your account is waiting for approval' : c.error);
  if (!c.can(action)) throw new HttpError(c.impersonating ? 403 : 404, c.impersonating ? 'read-only impersonation' : 'not found');
  return c;
}

export function errorResponse(e: unknown): Response {
  if (e instanceof HttpError) return Response.json({ error: e.message, ...e.body }, { status: e.status });
  const dbMsg = String((e as { cause?: unknown })?.cause ?? e);
  if (dbMsg.includes('txn_invoice_uq')) return Response.json({ error: 'This invoice is already in the Ledger (same party, bill number, amount and year).' }, { status: 409 });
  if (dbMsg.includes('txn_bank_line_uq')) return Response.json({ error: 'This bank line already belongs to another entry.' }, { status: 409 });
  if (dbMsg.includes('txn_firm_utr_uq')) return Response.json({ error: 'This UTR is already recorded on another entry.' }, { status: 409 });
  if (e instanceof ZodError) return Response.json({ error: 'invalid input', issues: e.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) }, { status: 400 });
  console.error(e);
  return Response.json({ error: 'internal error' }, { status: 500 });
}

/** Wraps a route handler with uniform error handling. */
export function route<A extends unknown[]>(fn: (...a: A) => Promise<Response>) {
  return async (...a: A) => {
    try {
      return await fn(...a);
    } catch (e) {
      unstable_rethrow(e); // let redirect()/notFound() through
      return errorResponse(e);
    }
  };
}

export async function clientIp() {
  const h = await headers();
  return h.get('x-forwarded-for')?.split(',')[0]?.trim() ?? h.get('x-real-ip') ?? null;
}
