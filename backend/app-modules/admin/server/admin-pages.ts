import 'server-only';
import { headers } from 'next/headers';
import { periodOf } from '@ledgerlens/core/dates';
import { and, appDb, asc, count, desc, eq, featureFlags, firms, ilike, memberships, or, sql, system, user, withFirm, type SQL } from '@ledgerlens/db';
import { queue, QUEUES, sharedUserKey } from '@ledgerlens/server';
import { databaseHealth } from '@ledgerlens/server/db-health';
import { auth } from '../../auth/server/auth';
import { getSession } from '../../shared/server/context';

/** Super-admin console data. Every page here sits under the admin layout, which calls requireSuperAdmin() first. */

export type AdminFirmRow = { firm_id: string; name: string; slug: string; status: string; has_ai_key: boolean; captures_processed: number; ai_cost_micro_usd: number | string; wa_connected: number; wa_total: number; members: number; created_at: string; kind?: string };

const thisMonth = () => periodOf(new Date(), 'Asia/Kolkata');
const firmOverview = async (period: string) => (await system.adminFirmOverview(period)) as unknown as AdminFirmRow[];
/** Every organization (id + name), for pickers. */
const allFirmOptions = async () => (await firmOverview('2000-01')).map((f) => ({ id: f.firm_id, name: f.name }));

/** Admin shell: registrations waiting for approval, and whether this admin also belongs to an organization. */
export async function loadAdminShell(userId: string) {
  const [[pending], ms] = await Promise.all([appDb().select({ n: count() }).from(user).where(eq(user.approvalStatus, 'pending')), system.userMemberships(userId)]);
  return { pending: pending?.n ?? 0, hasFirm: ms.length > 0 };
}

/** Overview: platform stats, growth (30 days), pending approvals, most active organizations, recent admin activity. */
export async function loadAdminOverview() {
  const [st, log, [pendingCount], pending, firmRows, usersDaily] = await Promise.all([
    system.adminPlatformStats(thisMonth()),
    system.adminPlatformAuditLog(8),
    appDb().select({ n: count() }).from(user).where(eq(user.approvalStatus, 'pending')),
    appDb().select({ id: user.id, name: user.name, email: user.email, createdAt: user.createdAt }).from(user).where(eq(user.approvalStatus, 'pending')).orderBy(desc(user.createdAt)).limit(5),
    firmOverview(thisMonth()),
    appDb().execute(sql`
      select to_char(d, 'YYYY-MM-DD') as day, coalesce(n, 0)::int as n from generate_series((now() at time zone 'Asia/Kolkata')::date - 29, (now() at time zone 'Asia/Kolkata')::date, interval '1 day') d
      left join (select (created_at at time zone 'Asia/Kolkata')::date as day, count(*) n from "user" where created_at > now() - interval '31 days' group by 1) x on x.day = d::date order by d`) as unknown as Promise<{ day: string; n: number }[]>,
  ]);
  const firmsDaily = new Map<string, number>();
  for (const f of firmRows) {
    const day = new Date(new Date(f.created_at).getTime() + 330 * 60_000).toISOString().slice(0, 10);
    firmsDaily.set(day, (firmsDaily.get(day) ?? 0) + 1);
  }
  return {
    st,
    log,
    pending,
    pendingN: pendingCount?.n ?? 0,
    growth: usersDaily.map((u) => ({ day: u.day, users: u.n, organizations: firmsDaily.get(u.day) ?? 0 })),
    topFirms: [...firmRows].sort((a, b) => b.captures_processed - a.captures_processed).slice(0, 5),
  };
}

/** Registrations waiting for approval, and the 20 most recently rejected. */
export async function loadApprovals() {
  const cols = { id: user.id, name: user.name, email: user.email, createdAt: user.createdAt };
  const [pending, rejected] = await Promise.all([
    appDb().select(cols).from(user).where(eq(user.approvalStatus, 'pending')).orderBy(desc(user.createdAt)),
    appDb().select(cols).from(user).where(eq(user.approvalStatus, 'rejected')).orderBy(desc(user.updatedAt)).limit(20),
  ]);
  return { pending, rejected };
}

/** Platform-level audit log. */
export const loadAdminAudit = (limit = 500) => system.adminPlatformAuditLog(limit);

/** All organizations with this month's activity. */
export async function loadAdminFirms(): Promise<AdminFirmRow[]> {
  return (await firmOverview(thisMonth())).map((r) => ({ ...r, created_at: new Date(r.created_at).toISOString() }));
}

/** The last 4 characters of the AI key all User logins share, or null when none is saved. */
export const loadUserAiKeyHint = async () => (await sharedUserKey())?.hint ?? null;

/** One organization and its members, or null when it does not exist. */
export async function loadAdminFirm(id: string) {
  if (!/^[0-9a-f-]{36}$/.test(id) || !(await system.firmExists(id))) return null;
  const data = await withFirm(id, async (tx) => {
    const [f] = await tx.select().from(firms).where(eq(firms.id, id));
    const ms = await tx
      .select({ id: memberships.id, role: memberships.role, status: memberships.status, inviteEmail: memberships.inviteEmail, userId: user.id, name: user.name, email: user.email, banned: user.banned })
      .from(memberships)
      .leftJoin(user, eq(user.id, memberships.userId))
      .where(eq(memberships.firmId, id))
      .orderBy(asc(memberships.createdAt));
    return { f: f!, ms };
  });
  const shared = data.f.kind === 'user' ? await sharedUserKey() : null;
  const overview = (await firmOverview(thisMonth())).find((r) => r.firm_id === id);
  return {
    firm: { id, kind: data.f.kind, name: data.f.name, slug: data.f.slug, status: data.f.status, gstin: data.f.gstin, hasKey: !!(shared ?? data.f.anthropicKeyEnc), keyHint: shared ? `${shared.hint} · same key for all users` : data.f.anthropicKeyHint, createdAt: data.f.createdAt.toISOString(), captures: overview?.captures_processed ?? 0, costUsd: Number(overview?.ai_cost_micro_usd ?? 0) / 1e6, wa: `${overview?.wa_connected ?? 0}/${overview?.wa_total ?? 0}` },
    members: data.ms.filter((m) => m.status !== 'disabled').map((m) => ({ id: m.id, role: m.role, status: m.status, userId: m.userId, name: m.name ?? m.inviteEmail ?? '—', email: m.email ?? m.inviteEmail ?? '', banned: !!m.banned })),
  };
}

/** System page: feature flags, queue counts, Evolution reachability, database health. */
export async function loadAdminSystem() {
  const [flags, queues, evo, health] = await Promise.all([
    appDb().select().from(featureFlags).orderBy(asc(featureFlags.key)),
    Promise.all(Object.values(QUEUES).map(async (q) => ({ name: q, ...((await queue(q).getJobCounts('waiting', 'active', 'delayed', 'failed', 'completed')) as Record<'waiting' | 'active' | 'delayed' | 'failed' | 'completed', number>) }))),
    fetch(process.env.EVOLUTION_BASE_URL!).then((r) => r.json() as Promise<{ version?: string }>).catch(() => null),
    databaseHealth(),
  ]);
  return { flags: flags.map((f) => ({ key: f.key, enabled: f.enabled, description: f.description })), queues, evolutionVersion: evo?.version ?? null, health };
}

/** Users list (≤ 500, newest first), searched by name/email and filtered; plus the organization picker. */
export async function loadAdminUsers(q: string | undefined, filter: string | undefined) {
  const conds: (SQL | undefined)[] = [
    q ? or(ilike(user.email, `%${q}%`), ilike(user.name, `%${q}%`)) : undefined,
    filter === 'admins' ? eq(user.role, 'admin') : undefined,
    filter === 'banned' ? eq(user.banned, true) : undefined,
    filter === 'pending' ? eq(user.approvalStatus, 'pending') : undefined,
    filter === 'no_firm' ? sql`not exists (select 1 from ll_admin_user_firm_summary() s where s.user_id = ${user.id})` : undefined,
  ];
  const [rows, summary] = await Promise.all([
    appDb()
      .select({ id: user.id, name: user.name, email: user.email, role: user.role, approval: user.approvalStatus, banned: user.banned, banReason: user.banReason, twoFactor: user.twoFactorEnabled, emailVerified: user.emailVerified, createdAt: user.createdAt })
      .from(user)
      .where(and(...conds))
      .orderBy(desc(user.createdAt))
      .limit(500),
    system.adminUserFirmSummary(),
  ]);
  const firmsBy = new Map(summary.map((s) => [s.user_id, s]));
  return {
    firms: await allFirmOptions(),
    rows: rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString(), firmCount: firmsBy.get(r.id)?.firms ?? 0, firmNames: firmsBy.get(r.id)?.firm_names ?? '' })),
  };
}

/** One user: profile, memberships, sessions, organization picker; null when not found. */
export async function loadAdminUser(id: string) {
  const [u] = await appDb().select().from(user).where(eq(user.id, id));
  if (!u) return null;
  const [ms, sessions, firmOptions, me] = await Promise.all([
    system.adminUserMemberships(id),
    auth.api.listUserSessions({ headers: await headers(), body: { userId: id } }).then((r) => r.sessions).catch(() => []),
    allFirmOptions(),
    getSession(),
  ]);
  return {
    isSelf: me?.user.id === id,
    user: { id: u.id, name: u.name, email: u.email, role: u.role ?? 'user', approval: u.approvalStatus, banned: !!u.banned, banReason: u.banReason, banExpires: u.banExpires?.toISOString() ?? null, twoFactor: !!u.twoFactorEnabled, emailVerified: u.emailVerified, createdAt: u.createdAt.toISOString() },
    memberships: ms.map((m) => ({ id: m.membership_id, firmId: m.firm_id, firmName: m.firm_name, firmStatus: m.firm_status, role: m.role, status: m.status })),
    sessions: sessions.map((s) => ({ id: s.id, createdAt: new Date(s.createdAt).toISOString(), expiresAt: new Date(s.expiresAt).toISOString(), ip: s.ipAddress ?? null, ua: s.userAgent ?? null })),
    firms: firmOptions,
  };
}
