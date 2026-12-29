'use client';
import * as React from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { ClipboardList, FileBarChart, FileQuestion, HelpCircle, Home, ReceiptText, Send, Settings } from 'lucide-react';
import { cn } from '@ledgerlens/ui';
import { SideNav } from '../../shared/ui/shell/side-nav';
import { LiveConnection } from '../../shared/ui/shell/live';
import { Notifications, type AppNotification } from '../../shared/ui/shell/notifications';
import { UserMenu } from '../../shared/ui/shell/user-menu';
import { useFresh } from './fresh';
import { ThemeMenu } from './theme-menu';

const NAV = [
  { href: '/my', label: 'Home', icon: Home, exact: true },
  { href: '/my/send', label: 'Send', icon: Send },
  { href: '/my/vouchers', label: 'Vouchers', icon: ReceiptText },
  { href: '/my/orders', label: 'Orders', icon: ClipboardList },
  { href: '/my/questions', label: 'Questions', icon: HelpCircle },
  { href: '/my/missing', label: 'What is missing', short: 'Missing', icon: FileQuestion },
  { href: '/my/reports', label: 'Reports', icon: FileBarChart },
  { href: '/my/settings', label: 'Settings', icon: Settings },
];

/** The User login's frame: the same left sidebar as the firm screens, with a few plain screens only. */
export function OwnerShell({
  name,
  questions,
  alerts,
  user,
  children,
}: {
  name: string;
  questions: number;
  alerts: AppNotification[];
  user: { name: string; email: string; theme?: string };
  children: React.ReactNode;
}) {
  const path = usePathname();
  const router = useRouter();
  // The questions and their count come with the page: read again when anything changes.
  useFresh(() => router.refresh());
  const [collapsed, setCollapsed] = React.useState(false);
  const items = NAV.map((n) => ({ ...n, badge: n.href === '/my/questions' && questions > 0 ? questions : undefined }));
  const sections = [{ title: 'Menu', items }];
  const navUser = { name: user.name || name, email: user.email, roleLabel: `User · ${name}` };
  const active = (n: (typeof items)[number]) => (n.exact ? path === n.href : path === n.href || path.startsWith(n.href + '/'));
  const here = items.find(active);

  return (
    <div className="min-h-dvh bg-bg text-text">
      <LiveConnection />
      {/* Desktop sidebar ≥1024 (collapsible) */}
      <aside className={cn('fixed inset-y-0 left-0 z-30 hidden lg:block', collapsed ? 'w-[72px]' : 'w-[248px]')}>
        <SideNav sections={sections} user={navUser} collapsed={collapsed} onToggle={() => setCollapsed((c) => !c)} />
      </aside>
      {/* Tablet rail 640–1023 */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-[72px] sm:block lg:hidden">
        <SideNav sections={sections} user={navUser} rail />
      </aside>

      <div className={cn('flex min-h-dvh flex-col sm:pl-[72px]', collapsed ? 'lg:pl-[72px]' : 'lg:pl-[248px]')}>
        <header className="sticky top-0 z-20 flex h-16 items-center gap-2 border-b border-line bg-surface/90 px-4 backdrop-blur sm:px-6">
          <nav aria-label="Breadcrumb" className="flex min-w-0 flex-1 items-center gap-2 text-[14px]">
            <span className="truncate text-text-3">{name}</span>
            {here ? (
              <>
                <span aria-hidden className="text-line-strong">/</span>
                <span className="flex items-center gap-1.5 truncate font-semibold text-text">
                  <here.icon size={16} strokeWidth={1.75} className="shrink-0 text-[var(--brass)]" aria-hidden /> {here.label}
                </span>
              </>
            ) : null}
          </nav>
          <ThemeMenu initial={user.theme} />
          <Notifications items={alerts} />
          <UserMenu user={{ name: navUser.name, email: user.email }} firms={[]} currentFirmId="" role={name} accountHref="/my/settings" accountLabel="Business details & password" />
        </header>
        <main id="main" className="mx-auto w-full max-w-[1320px] flex-1 px-4 pb-24 pt-6 sm:px-8 sm:pb-10 sm:pt-8">
          {children}
        </main>
      </div>

      {/* Phone bottom bar <640: seven fit; Settings is in the menu at the top right */}
      <nav aria-label="Tabs" className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-7 border-t border-line bg-surface pb-[env(safe-area-inset-bottom)] sm:hidden">
        {items.filter((n) => n.href !== '/my/settings').map((n) => (
          <Link
            key={n.href}
            href={n.href}
            aria-current={active(n) ? 'page' : undefined}
            className={cn('relative flex h-14 flex-col items-center justify-center gap-0.5 text-[10px] font-medium', active(n) ? 'text-text' : 'text-text-3')}
          >
            <n.icon size={20} strokeWidth={1.5} aria-hidden />
            {'short' in n ? n.short : n.label}
            {n.badge ? <span className="num absolute right-[22%] top-1.5 rounded-full bg-gold px-1 text-[10px] leading-4 text-on-brand">{n.badge}</span> : null}
          </Link>
        ))}
      </nav>
    </div>
  );
}
