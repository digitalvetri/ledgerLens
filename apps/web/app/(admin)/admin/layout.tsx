import Link from 'next/link';
import { brand } from '@ledgerlens/config/brand';
import { Badge } from '@ledgerlens/ui';
import { requireSuperAdmin } from '@/lib/admin';
import { AdminNav } from './nav';

export const dynamic = 'force-dynamic';

/** Platform admin area (LedgerLens operators). Separate from each firm's own Settings → Members. */
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const s = await requireSuperAdmin();
  return (
    <div className="min-h-dvh bg-bg">
      <header className="sticky top-0 z-20 border-b border-line bg-bg/95 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-[1400px] items-center gap-4 px-4 sm:px-6">
          <Link href="/admin" className="flex min-w-0 items-center gap-2 font-semibold"><span aria-hidden className="text-gold">◆</span> <span className="truncate">{brand.name}</span> <span className="font-normal text-text-3">Admin</span></Link>
          <Badge tone="info" className="hidden sm:inline-flex">{s.user.email}</Badge>
          <Link href="/dashboard" className="ml-auto shrink-0 text-sm text-text-2 underline underline-offset-2"><span className="sm:hidden">App</span><span className="hidden sm:inline">Back to app</span></Link>
        </div>
        <AdminNav />
      </header>
      <main id="main" className="mx-auto max-w-[1400px] px-4 py-6 sm:px-6">{children}</main>
    </div>
  );
}
