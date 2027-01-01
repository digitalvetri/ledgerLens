import { requireSuperAdmin } from '@ledgerlens/modules/admin/server/admin';
import { loadAdminUsers } from '@ledgerlens/modules/admin/server/admin-pages';
import { UsersView } from '@ledgerlens/modules/admin/ui/users-view';

export const metadata = { title: 'Admin · All logins' };
export const dynamic = 'force-dynamic';

export default async function AdminUsers({ searchParams }: { searchParams: Promise<{ q?: string; filter?: string }> }) {
  await requireSuperAdmin();
  const sp = await searchParams;
  const q = sp.q?.trim();
  const { firms, rows } = await loadAdminUsers(q, sp.filter);
  return <UsersView q={q ?? ''} filter={sp.filter ?? ''} firms={firms} rows={rows} />;
}
