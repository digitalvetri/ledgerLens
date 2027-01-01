import { requireSuperAdmin } from '@ledgerlens/modules/admin/server/admin';
import { redirect } from 'next/navigation';
import { loadAdminUser } from '@ledgerlens/modules/admin/server/admin-pages';
import { UserDetail } from '@ledgerlens/modules/admin/ui/user-detail';

export const metadata = { title: 'Admin · User' };
export const dynamic = 'force-dynamic';

export default async function AdminUserPage({ params }: { params: Promise<{ id: string }> }) {
  await requireSuperAdmin();
  const { id } = await params;
  const d = await loadAdminUser(id);
  if (!d) redirect('/admin/users');
  return <UserDetail isSelf={d.isSelf} user={d.user} memberships={d.memberships} sessions={d.sessions} firms={d.firms} />;
}
