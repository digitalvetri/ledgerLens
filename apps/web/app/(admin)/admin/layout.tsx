import { appDb, count, eq, system, user } from '@ledgerlens/db';
import { AdminShell } from '@/components/shell/admin-shell';
import { requireSuperAdmin } from '@/lib/admin';

export const dynamic = 'force-dynamic';

/** Super admin console (LedgerLens operators). Separate from each organization's own Settings → Members. */
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const s = await requireSuperAdmin();
  const [[pending], memberships] = await Promise.all([
    appDb().select({ n: count() }).from(user).where(eq(user.approvalStatus, 'pending')),
    system.userMemberships(s.user.id),
  ]);
  return (
    <AdminShell user={{ name: s.user.name, email: s.user.email, theme: (s.user as { theme?: string }).theme }} pending={pending?.n ?? 0} hasFirm={memberships.length > 0}>
      {children}
    </AdminShell>
  );
}
