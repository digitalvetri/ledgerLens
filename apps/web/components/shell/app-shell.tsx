'use client';
import * as React from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  ArrowLeftRight,
  ChevronsLeft,
  FileDown,
  Home,
  Inbox,
  MoreHorizontal,
  Search,
  Settings,
  Table2,
  Users,
} from 'lucide-react';
import { brand } from '@ledgerlens/config/brand';
import { Banner, CommandPalette, Sheet, cn, type CommandItem } from '@ledgerlens/ui';
import { LiveConnection, useLive, useOnline } from './live';
import { ThemeToggle } from './theme-toggle';
import { UserMenu } from './user-menu';

export interface ShellProps {
  children: React.ReactNode;
  user: { name: string; email: string; theme?: string | null };
  firm: { id: string; name: string; status: string };
  firms: { id: string; name: string }[];
  role: string;
  reviewCount: number;
  banners: { wa: 'none' | 'disconnected' | 'banned' | 'not_connected'; noAiKey: boolean; awaitingKey: number; impersonating: boolean };
  canManageKeys: boolean;
  superAdmin: boolean;
}

const NAV = [
  { href: '/dashboard', label: 'Home', icon: Home },
  { href: '/review', label: 'Review', icon: Inbox, badge: true },
  { href: '/ledger', label: 'Ledger', icon: Table2 },
  { href: '/clients', label: 'Clients', icon: Users },
  { href: '/recon', label: 'Recon', icon: ArrowLeftRight },
  { href: '/exports', label: 'Exports', icon: FileDown },
];
const NAV2 = [
  { href: '/settings', label: 'Settings', icon: Settings },
];

export function AppShell(p: ShellProps) {
  const path = usePathname();
  const router = useRouter();
  const online = useOnline();
  const [collapsed, setCollapsed] = React.useState(false);
  const [cmd, setCmd] = React.useState(false);
  const [more, setMore] = React.useState(false);
  const [reviewCount, setReviewCount] = React.useState(p.reviewCount);
  React.useEffect(() => setReviewCount(p.reviewCount), [p.reviewCount]);
  useLive((e) => {
    if (e.type === 'capture' && e.reviewState === 'needs_review') setReviewCount((n) => n + 1);
    if (e.type === 'wa') router.refresh();
  });

  const active = (href: string) => path === href || path.startsWith(href + '/');
  const nav2 = NAV2;
  const items: CommandItem[] = [
    ...[...NAV, ...nav2].map((n) => ({ id: n.href, label: n.label, group: 'Go to', onSelect: () => router.push(n.href) })),
    { id: 'wa', label: 'WhatsApp connection', group: 'Go to', onSelect: () => router.push('/settings/whatsapp') },
    { id: 'groups', label: 'Map groups to clients', group: 'Go to', onSelect: () => router.push('/clients/groups') },
    { id: 'members', label: 'Members & roles', group: 'Go to', onSelect: () => router.push('/settings/members') },
    { id: 'keys', label: 'API keys', group: 'Go to', onSelect: () => router.push('/settings/api-keys') },
    { id: 'upload', label: 'Upload bank statement', group: 'Actions', onSelect: () => router.push('/recon?upload=1') },
    { id: 'export', label: 'Download all groups', group: 'Actions', onSelect: () => router.push('/exports') },
    ...(p.superAdmin ? [{ id: 'admin', label: 'Admin · users & firms', group: 'Go to', onSelect: () => router.push('/admin') }] : []),
  ];

  const navLink = (n: (typeof NAV)[number], rail: boolean) => (
    <Link
      key={n.href}
      href={n.href}
      aria-current={active(n.href) ? 'page' : undefined}
      title={rail ? n.label : undefined}
      className={cn(
        'relative flex h-11 items-center gap-3 rounded-[var(--radius-sm)] px-3 text-sm font-medium transition-colors duration-[var(--dur)]',
        active(n.href) ? 'bg-surface-2 text-text' : 'text-text-2 hover:bg-surface-2 hover:text-text',
        rail && 'justify-center px-0',
      )}
    >
      <n.icon size={20} strokeWidth={1.5} aria-hidden />
      <span className={cn(rail && 'sr-only')}>{n.label}</span>
      {'badge' in n && n.badge && reviewCount > 0 ? (
        <span
          className={cn(
            'num ml-auto rounded-full bg-text px-1.5 text-[11px] leading-5 text-bg',
            rail && 'absolute right-1 top-1 ml-0',
          )}
          aria-label={`${reviewCount} need review`}
        >
          {reviewCount}
        </span>
      ) : null}
    </Link>
  );

  const sidebar = (rail: boolean) => (
    <nav aria-label="Main" className="flex h-full flex-col gap-1 p-3">
      <Link href="/dashboard" className={cn('mb-4 flex h-10 items-center gap-2 px-2 font-semibold tracking-tight', rail && 'justify-center px-0')}>
        <span aria-hidden className="text-gold">◆</span>
        <span className={cn(rail && 'sr-only')}>{brand.name}</span>
      </Link>
      {NAV.map((n) => navLink(n, rail))}
      <div className="my-3 h-px bg-line" />
      {nav2.map((n) => navLink(n, rail))}
      {p.superAdmin ? navLink({ href: '/admin', label: 'Admin', icon: Settings }, rail) : null}
      <button
        type="button"
        onClick={() => setCollapsed((c) => !c)}
        className="mt-auto hidden h-10 items-center gap-2 rounded-[var(--radius-sm)] px-3 text-[13px] text-text-3 hover:bg-surface-2 lg:flex"
        aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
      >
        <ChevronsLeft size={16} strokeWidth={1.5} className={cn(collapsed && 'rotate-180')} />
        {!rail && 'Collapse'}
      </button>
    </nav>
  );

  const waBanner =
    p.banners.wa === 'disconnected' || p.banners.wa === 'banned' ? (
      <Banner tone="bad" action={<Link className="underline underline-offset-2" href="/settings/whatsapp">Reconnect</Link>}>
        WhatsApp {p.banners.wa === 'banned' ? 'number was restricted' : 'is disconnected'} — new screenshots are not being captured.
      </Banner>
    ) : null;

  return (
    <div className="min-h-dvh bg-bg">
      <LiveConnection />
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-[70] focus:rounded focus:bg-surface focus:px-3 focus:py-2">
        Skip to content
      </a>
      {/* Desktop sidebar ≥1024 (240px, collapsible) */}
      <aside className={cn('fixed inset-y-0 left-0 z-30 hidden border-r border-line bg-surface lg:block', collapsed ? 'w-16' : 'w-60')}>
        {sidebar(collapsed)}
      </aside>
      {/* Tablet rail 640–1023 (64px) */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-16 border-r border-line bg-surface sm:block lg:hidden">{sidebar(true)}</aside>

      <div className={cn('flex min-h-dvh flex-col sm:pl-16', collapsed ? 'lg:pl-16' : 'lg:pl-60')}>
        <header className="sticky top-0 z-20 flex h-14 items-center gap-2 border-b border-line bg-bg/95 px-4 backdrop-blur sm:px-6">
          <Link href="/dashboard" className="flex items-center gap-2 font-semibold sm:hidden">
            <span aria-hidden className="text-gold">◆</span> {brand.name}
          </Link>
          <span className="hidden truncate text-[13px] text-text-3 sm:inline">{p.firm.name}</span>
          <div className="ml-auto flex items-center gap-1">
            <button
              type="button"
              onClick={() => setCmd(true)}
              className="hidden h-9 items-center gap-2 rounded-[var(--radius-sm)] border border-line bg-surface px-3 text-[13px] text-text-3 hover:border-line-strong md:flex"
            >
              <Search size={14} strokeWidth={1.5} /> Search <kbd className="num rounded border border-line px-1 text-[11px]">⌘K</kbd>
            </button>
            <button type="button" aria-label="Search" onClick={() => setCmd(true)} className="grid size-11 place-items-center rounded-[var(--radius-sm)] text-text-2 hover:bg-surface-2 md:hidden">
              <Search size={18} strokeWidth={1.5} />
            </button>
            <ThemeToggle initial={p.user.theme ?? 'system'} />
            <UserMenu user={p.user} firms={p.firms} currentFirmId={p.firm.id} role={p.role} />
          </div>
        </header>
        <div aria-live="polite">
          {p.banners.impersonating ? <Banner tone="info" action={<form action="/api/admin/impersonate" method="post"><input type="hidden" name="stop" value="1" /><button className="underline">Exit</button></form>}>Viewing {p.firm.name} as platform admin (read-only, logged).</Banner> : null}
          {!online ? <Banner tone="warn">You are offline. Changes will not be saved until the connection returns.</Banner> : null}
          {waBanner}
          {p.banners.noAiKey && !path.startsWith('/settings/api-keys') ? (
            <Banner tone="warn" action={p.canManageKeys ? <Link className="underline underline-offset-2" href="/settings/api-keys">Add API key</Link> : undefined}>
              {p.banners.awaitingKey
                ? `${p.banners.awaitingKey} screenshot${p.banners.awaitingKey === 1 ? ' is' : 's are'} stored and waiting — add your Anthropic API key to read them.`
                : 'Add your Anthropic API key so screenshots can be read automatically.'}
            </Banner>
          ) : null}
          {p.banners.wa === 'not_connected' && !path.startsWith('/settings/whatsapp') && !path.startsWith('/onboarding') ? (
            <Banner tone="info" action={<Link className="underline underline-offset-2" href="/settings/whatsapp">Connect</Link>}>
              Connect a dedicated WhatsApp number to start capturing screenshots.
            </Banner>
          ) : null}
        </div>
        <main id="main" className="mx-auto w-full max-w-[1280px] flex-1 px-4 pb-24 pt-6 sm:px-6 sm:pb-10">
          {p.children}
        </main>
      </div>

      {/* Mobile bottom tab bar <640 */}
      <nav aria-label="Tabs" className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-line bg-surface pb-[env(safe-area-inset-bottom)] sm:hidden">
        {[NAV[0]!, NAV[1]!, NAV[2]!, NAV[3]!].map((n) => (
          <Link
            key={n.href}
            href={n.href}
            aria-current={active(n.href) ? 'page' : undefined}
            className={cn('relative flex h-14 flex-col items-center justify-center gap-0.5 text-[11px] font-medium', active(n.href) ? 'text-text' : 'text-text-3')}
          >
            <n.icon size={20} strokeWidth={1.5} aria-hidden />
            {n.label}
            {n.badge && reviewCount > 0 ? (
              <span className="num absolute right-[22%] top-1.5 rounded-full bg-text px-1 text-[10px] leading-4 text-bg">{reviewCount}</span>
            ) : null}
          </Link>
        ))}
        <button type="button" onClick={() => setMore(true)} className="flex h-14 flex-col items-center justify-center gap-0.5 text-[11px] font-medium text-text-3">
          <MoreHorizontal size={20} strokeWidth={1.5} aria-hidden /> More
        </button>
      </nav>
      <Sheet open={more} onOpenChange={setMore} title="More">
        <div className="flex flex-col p-3">
          {[NAV[4]!, NAV[5]!, ...nav2].map((n) => (
            <Link key={n.href} href={n.href} onClick={() => setMore(false)} className="flex h-12 items-center gap-3 rounded-[var(--radius-sm)] px-3 text-[15px] hover:bg-surface-2">
              <n.icon size={20} strokeWidth={1.5} /> {n.label}
            </Link>
          ))}
        </div>
      </Sheet>
      <CommandPalette items={items} open={cmd} onOpenChange={setCmd} />
    </div>
  );
}
