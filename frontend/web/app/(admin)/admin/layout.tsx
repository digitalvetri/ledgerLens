import { AdminShell } from '@ledgerlens/modules/shared/ui/shell/admin-shell';
import { requireSuperAdmin } from '@ledgerlens/modules/admin/server/admin';
import { loadAdminShell } from '@ledgerlens/modules/admin/server/admin-pages';

export const dynamic = 'force-dynamic';

/** Super admin console (LedgerLens operators). Separate from each organization's own Settings → Members. */
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const s = await requireSuperAdmin();
  const { pending, hasFirm } = await loadAdminShell(s.user.id);
  return (
    <AdminShell user={{ name: s.user.name, email: s.user.email, theme: (s.user as { theme?: string }).theme }} pending={pending} hasFirm={hasFirm}>
      {children}
    </AdminShell>
  );
}
