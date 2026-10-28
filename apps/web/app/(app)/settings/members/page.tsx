import { asc, eq, memberships, ne, and, user } from '@ledgerlens/db';
import { requireFirm } from '@/lib/context';
import { MembersView } from './members-view';

export const metadata = { title: 'Members & roles' };
export const dynamic = 'force-dynamic';

export default async function Page() {
  const c = await requireFirm('read', '/settings/members');
  const rows = await c.db((tx) =>
    tx
      .select({ id: memberships.id, role: memberships.role, status: memberships.status, inviteEmail: memberships.inviteEmail, name: user.name, email: user.email, userId: memberships.userId, twoFactor: user.twoFactorEnabled })
      .from(memberships)
      .leftJoin(user, eq(user.id, memberships.userId))
      .where(and(eq(memberships.firmId, c.firmId), ne(memberships.status, 'disabled')))
      .orderBy(asc(memberships.createdAt)),
  );
  return <MembersView rows={rows.map((r) => ({ ...r, isMe: r.userId === c.user.id }))} canManage={c.can('manage_members')} isOwner={c.role === 'owner'} />;
}
