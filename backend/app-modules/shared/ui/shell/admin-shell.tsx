'use client';
import * as React from 'react';
import Link from 'next/link';
import { Bell, Building2, Gauge, Menu, ScrollText, Server, ShieldCheck, UserCog, Users } from 'lucide-react';
import { Dialog as D } from 'radix-ui';
import { SideNav } from './side-nav';
import { ThemeToggle } from './theme-toggle';
import { UserMenu } from './user-menu';

/** Super admin console shell: dark sidebar, top bar with approvals bell, account menu and logout. */
export function AdminShell({ children, user, pending, hasFirm }: { children: React.ReactNode; user: { name: string; email: string; theme?: string | null }; pending: number; hasFirm: boolean }) {
  const [collapsed, setCollapsed] = React.useState(false);
  const [open, setOpen] = React.useState(false);
  const sections = [
    {
      title: 'Console',
      items: [
        { href: '/admin', label: 'Overview', icon: Gauge, exact: true },
        { href: '/admin/approvals', label: 'Approvals', icon: ShieldCheck, badge: pending || undefined },
        { href: '/admin/users', label: 'Users', icon: Users },
        { href: '/admin/firms', label: 'Organizations', icon: Building2 },
      ],
    },
    {
      title: 'Platform',
      items: [
        { href: '/admin/audit', label: 'Audit log', icon: ScrollText },
        { href: '/admin/system', label: 'System', icon: Server },
        { href: '/admin/account', label: 'My account', icon: UserCog },
      ],
    },
  ];
  const navUser = { name: user.name, email: user.email, roleLabel: 'Super admin' };
  return (
    <div className="min-h-dvh bg-bg">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-[70] focus:rounded focus:bg-surface focus:px-3 focus:py-2">Skip to content</a>
      <aside className={collapsed ? 'fixed inset-y-0 left-0 z-30 hidden w-[72px] lg:block' : 'fixed inset-y-0 left-0 z-30 hidden w-[248px] lg:block'}>
        <SideNav sections={sections} user={navUser} subtitle="Admin console" collapsed={collapsed} onToggle={() => setCollapsed((c) => !c)} />
      </aside>
      <div className={collapsed ? 'flex min-h-dvh flex-col lg:pl-[72px]' : 'flex min-h-dvh flex-col lg:pl-[248px]'}>
        <header className="sticky top-0 z-20 flex h-16 items-center gap-2 border-b border-line bg-surface/90 px-4 backdrop-blur sm:px-8">
          <button type="button" aria-label="Open menu" onClick={() => setOpen(true)} className="grid size-10 place-items-center rounded-[8px] text-text-2 hover:bg-surface-2 lg:hidden">
            <Menu size={20} />
          </button>
          <span className="text-[14px] font-medium text-text-2">Super admin</span>
          <div className="ml-auto flex items-center gap-1">
            {hasFirm ? <Link href="/dashboard" className="hidden h-9 items-center rounded-[8px] px-3 text-[13px] font-medium text-text-2 hover:bg-surface-2 sm:inline-flex">Open app</Link> : null}
            <Link href="/admin/approvals" aria-label={`${pending} registrations waiting for approval`} className="relative grid size-10 place-items-center rounded-[8px] text-text-2 hover:bg-surface-2">
              <Bell size={18} strokeWidth={1.75} />
              {pending ? <span className="num absolute right-1.5 top-1.5 min-w-4 rounded-full bg-bad px-1 text-center text-[10px] font-semibold leading-4 text-white">{pending}</span> : null}
            </Link>
            <ThemeToggle initial={user.theme ?? 'system'} />
            <UserMenu user={user} firms={[]} currentFirmId="" role="super admin" accountHref="/admin/account" />
          </div>
        </header>
        <main id="main" className="mx-auto w-full max-w-[1320px] flex-1 px-4 py-6 sm:px-8 sm:py-8">{children}</main>
      </div>
      <D.Root open={open} onOpenChange={setOpen}>
        <D.Portal>
          <D.Overlay className="ll-fade fixed inset-0 z-50 bg-black/40" />
          <D.Content className="fixed inset-y-0 left-0 z-50 w-[272px] shadow-[var(--shadow-overlay)]" onClick={(e) => (e.target as HTMLElement).closest('a') && setOpen(false)}>
            <D.Title className="sr-only">Menu</D.Title>
            <D.Description className="sr-only">Admin navigation</D.Description>
            <SideNav sections={sections} user={navUser} subtitle="Admin console" />
          </D.Content>
        </D.Portal>
      </D.Root>
    </div>
  );
}
