import { notFound } from 'next/navigation';
import { headers } from 'next/headers';
import { appDb, eq, system, user } from '@ledgerlens/db';
import { auth } from '@/lib/auth';
import { getSession } from '@/lib/context';
import { UserDetail } from './user-detail';

export const metadata = { title: 'Admin · User' };
export const dynamic = 'force-dynamic';

export default async function AdminUserPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [u] = await appDb().select().from(user).where(eq(user.id, id));
  if (!u) notFound();
  const [memberships, sessions, firms, me] = await Promise.all([
    system.adminUserMemberships(id),
    auth.api.listUserSessions({ headers: await headers(), body: { userId: id } }).then((r) => r.sessions).catch(() => []),
    system.adminFirmOverview('2000-01') as unknown as Promise<{ firm_id: string; name: string }[]>,
    getSession(),
  ]);
  return (
    <UserDetail
      isSelf={me?.user.id === id}
      user={{ id: u.id, name: u.name, email: u.email, role: u.role ?? 'user', approval: u.approvalStatus, banned: !!u.banned, banReason: u.banReason, banExpires: u.banExpires?.toISOString() ?? null, twoFactor: !!u.twoFactorEnabled, emailVerified: u.emailVerified, createdAt: u.createdAt.toISOString() }}
      memberships={memberships.map((m) => ({ id: m.membership_id, firmId: m.firm_id, firmName: m.firm_name, firmStatus: m.firm_status, role: m.role, status: m.status }))}
      sessions={sessions.map((s) => ({ id: s.id, createdAt: new Date(s.createdAt).toISOString(), expiresAt: new Date(s.expiresAt).toISOString(), ip: s.ipAddress ?? null, ua: s.userAgent ?? null }))}
      firms={firms.map((f) => ({ id: f.firm_id, name: f.name }))}
    />
  );
}
