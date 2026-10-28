import { and, appDb, desc, eq, ilike, or, sql, system, user, type SQL } from '@ledgerlens/db';
import { UsersView } from './users-view';

export const metadata = { title: 'Admin · Users' };
export const dynamic = 'force-dynamic';

export default async function AdminUsers({ searchParams }: { searchParams: Promise<{ q?: string; filter?: string }> }) {
  const sp = await searchParams;
  const q = sp.q?.trim();
  const conds: (SQL | undefined)[] = [
    q ? or(ilike(user.email, `%${q}%`), ilike(user.name, `%${q}%`)) : undefined,
    sp.filter === 'admins' ? eq(user.role, 'admin') : undefined,
    sp.filter === 'banned' ? eq(user.banned, true) : undefined,
    sp.filter === 'pending' ? eq(user.approvalStatus, 'pending') : undefined,
    sp.filter === 'no_firm' ? sql`not exists (select 1 from ll_admin_user_firm_summary() s where s.user_id = ${user.id})` : undefined,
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
  const firms = new Map(summary.map((s) => [s.user_id, s]));
  const firmOptions = (await system.adminFirmOverview('2000-01')) as unknown as { firm_id: string; name: string }[];
  return (
    <UsersView
      q={q ?? ''}
      filter={sp.filter ?? ''}
      firms={firmOptions.map((f) => ({ id: f.firm_id, name: f.name }))}
      rows={rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString(), firmCount: firms.get(r.id)?.firms ?? 0, firmNames: firms.get(r.id)?.firm_names ?? '' }))}
    />
  );
}
