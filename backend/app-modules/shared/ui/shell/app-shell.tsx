'use client';
import * as React from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  BookOpen,
  BookMarked,
  FileDown,
  Home,
  Inbox,
  MoreHorizontal,
  Share2,
  Shuffle,
  Search,
  Settings,
  ShieldCheck,
  Users,
  FileText,
  Wrench,
} from 'lucide-react';
import { Banner, CommandPalette, Sheet, cn, type CommandItem } from '@ledgerlens/ui';
import { LiveConnection, useLive, useOnline } from './live';
import { api } from '../fetch';
import { Notifications, type AppNotification } from './notifications';
import { ThemeToggle } from './theme-toggle';
import { UserMenu } from './user-menu';
import { SideNav } from './side-nav';
import { BrandMark } from '../brand-mark';
import { CreateMenu } from './create-menu';

export interface ShellProps {
  children: React.ReactNode;
  user: { name: string; email: string; theme?: string | null };
  firm: { id: string; name: string; status: string };
  firms: { id: string; name: string }[];
  role: string;
  reviewCount: number;
  /** Statements needing action; clients with missing proof this month. */
  badges?: { statements: number };
  notifications?: AppNotification[];
  banners: { wa: 'none' | 'disconnected' | 'banned' | 'not_connected'; noAiKey: boolean; awaitingKey: number; impersonating: boolean };
  canManageKeys: boolean;
  superAdmin: boolean;
}

type BadgeKey = 'review' | 'statements';
const NAV: { href: string; label: string; icon: typeof Home; badge?: BadgeKey }[] = [
  { href: '/dashboard', label: 'Home', icon: Home },
  { href: '/clients', label: 'Clients', icon: Users },
  { href: '/ledger', label: 'Ledger', icon: BookOpen },
  { href: '/review', label: 'Review', icon: Inbox, badge: 'review' },
  { href: '/reports', label: 'Reports', icon: Share2 },
  { href: '/exports', label: 'Exports', icon: FileDown },
  // The fresh 1:1 AuditOS copy, kept separate from the old Data entry (user, 2026-12-04).
  { href: '/auditos-books', label: 'Books', icon: BookMarked },
];
// Work: Document formats (incl. quotations, engagement letters) and Tools & Converters (user, 2026-12-09).
const WORK: { href: string; label: string; icon: typeof Home; badge?: BadgeKey }[] = [
  { href: '/documents', label: 'Document formats', icon: FileText },
  { href: '/tools', label: 'Tools', icon: Wrench },
  // Customer's day book / bank book → Books import files (user, 2026-12-04; moved under Work 2026-12-09).
  { href: '/book-converter', label: 'Book converter', icon: Shuffle },
];
const NAV2: { href: string; label: string; icon: typeof Home; badge?: BadgeKey }[] = [
  { href: '/settings', label: 'Settings', icon: Settings },
];
// "Older tools" (Statements, Reconcile, Bookkeeping, Data entry) removed from the menu at the owner's request
// (2026-12-04); their pages and code stay. To bring them back, restore this list and the 'Older tools' section:
//   /statements Statements · /recon Reconcile · /books Bookkeeping · /data-entry Data entry
/** Phone bottom bar: the four most used; the rest is under "More". */
const TABS = ['/dashboard', '/review', '/ledger', '/auditos-books'];
const TAB_ITEMS = TABS.map((h) => NAV.find((n) => n.href === h)!);
const MORE_ITEMS = [...NAV.filter((n) => !TABS.includes(n.href)), ...WORK];

export function AppShell(p: ShellProps) {
  const path = usePathname();
  const router = useRouter();
  const online = useOnline();
  const [collapsed, setCollapsed] = React.useState(false);
  const [cmd, setCmd] = React.useState(false);
  const [more, setMore] = React.useState(false);
  // Counted by the server, never up or down here: a guess that missed one approval would stay wrong.
  const [alerts, setAlerts] = React.useState({ review: p.reviewCount, notifications: p.notifications ?? [] });
  React.useEffect(() => setAlerts({ review: p.reviewCount, notifications: p.notifications ?? [] }), [p.reviewCount, p.notifications]);
  const timer = React.useRef<ReturnType<typeof setTimeout>>(undefined);
  const recount = React.useCallback(() => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void api<{ review: number; notifications: AppNotification[] }>('/api/me/alerts').then(setAlerts, () => {}), 600);
  }, []);
  React.useEffect(() => {
    window.addEventListener('ll:changed', recount);
    return () => {
      clearTimeout(timer.current);
      window.removeEventListener('ll:changed', recount);
    };
  }, [recount]);
  const badgeOf = (k: BadgeKey) => (k === 'review' ? alerts.review : (p.badges?.[k] ?? 0));
  useLive((e) => {
    if (e.type === 'capture') recount();
    if (e.type === 'wa') router.refresh();
  });

  const active = (href: string) => path === href || path.startsWith(href + '/');
  const nav2 = [...NAV2]; // search and the phone "More" sheet
  const here = [...NAV, ...WORK, ...nav2, { href: '/admin', label: 'Admin console', icon: ShieldCheck }]
    .filter((n) => active(n.href))
    .sort((a, b) => b.href.length - a.href.length)[0];
  const items: CommandItem[] = [
    ...[...NAV, ...WORK, ...nav2].map((n) => ({ id: n.href, label: n.label, group: 'Go to', onSelect: () => router.push(n.href) })),
    { id: 'wa', label: 'WhatsApp connection', group: 'Go to', onSelect: () => router.push('/settings/whatsapp') },
    { id: 'groups', label: 'Map groups to clients', group: 'Go to', onSelect: () => router.push('/clients/groups') },
    { id: 'members', label: 'Members & roles', group: 'Go to', onSelect: () => router.push('/settings/members') },
    { id: 'keys', label: 'API keys', group: 'Go to', onSelect: () => router.push('/settings/api-keys') },
    { id: 'export', label: 'Download all groups', group: 'Actions', onSelect: () => router.push('/exports') },
    ...(p.superAdmin ? [{ id: 'admin', label: 'Admin · users & firms', group: 'Go to', onSelect: () => router.push('/admin') }] : []),
  ];

  const sections = [
    { title: 'Workspace', items: NAV.map((n) => ({ ...n, badge: n.badge ? badgeOf(n.badge) || undefined : undefined })) },
    { title: 'Work', items: WORK.map(({ badge: _b, ...n }) => n) },
    { title: 'Organization', items: [...NAV2.map(({ badge: _b, ...n }) => n), ...(p.superAdmin ? [{ href: '/admin', label: 'Admin console', icon: ShieldCheck }] : [])] },
  ];
  const navUser = { name: p.user.name, email: p.user.email, roleLabel: `${p.role[0]!.toUpperCase()}${p.role.slice(1)} · ${p.firm.name}` };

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
      {/* Desktop sidebar ≥1024 (248px, collapsible) */}
      <aside className={cn('fixed inset-y-0 left-0 z-30 hidden lg:block', collapsed ? 'w-[72px]' : 'w-[248px]')}>
        <SideNav sections={sections} user={navUser} subtitle={p.firm.name} collapsed={collapsed} onToggle={() => setCollapsed((c) => !c)} />
      </aside>
      {/* Tablet rail 640–1023 */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-[72px] sm:block lg:hidden">
        <SideNav sections={sections} user={navUser} rail />
      </aside>

      <div className={cn('flex min-h-dvh flex-col sm:pl-[72px]', collapsed ? 'lg:pl-[72px]' : 'lg:pl-[248px]')}>
        <header className="sticky top-0 z-20 flex h-16 items-center gap-1 border-b sm:gap-2 border-line bg-surface/90 px-3 backdrop-blur sm:px-6">
          <Link href="/dashboard" className="flex items-center gap-2 font-semibold sm:hidden">
            <BrandMark size="sm" />
          </Link>
          <nav aria-label="Breadcrumb" className="hidden min-w-0 items-center gap-2 text-[14px] sm:flex">
            <span className="truncate text-text-3">{p.firm.name}</span>
            {here ? (
              <>
                <span aria-hidden className="text-line-strong">/</span>
                <span className="flex items-center gap-1.5 truncate font-semibold text-text">
                  <here.icon size={16} strokeWidth={1.75} className="shrink-0 text-[var(--brass)]" aria-hidden /> {here.label}
                </span>
              </>
            ) : null}
          </nav>
          <div className="ml-auto flex items-center gap-0.5 sm:gap-2.5">
            <button
              type="button"
              aria-label="Search (Ctrl+K)"
              title="Search  ·  Ctrl+K"
              onClick={() => setCmd(true)}
              className="grid size-10 place-items-center rounded-full bg-surface-2 text-text-2 transition hover:bg-line hover:text-text"
            >
              <Search size={18} strokeWidth={1.75} />
            </button>
            <ThemeToggle initial={p.user.theme ?? 'system'} />
            <Notifications items={alerts.notifications} />
            <CreateMenu />
            <span aria-hidden className="mx-1 hidden h-8 w-px bg-line sm:block" />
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
        <main id="main" className="mx-auto w-full max-w-[1320px] flex-1 px-4 pb-24 pt-6 sm:px-8 sm:pb-10 sm:pt-8">
          {p.children}
        </main>
      </div>

      {/* Mobile bottom tab bar <640 */}
      <nav aria-label="Tabs" className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-line bg-surface pb-[env(safe-area-inset-bottom)] sm:hidden">
        {TAB_ITEMS.map((n) => (
          <Link
            key={n.href}
            href={n.href}
            aria-current={active(n.href) ? 'page' : undefined}
            className={cn('relative flex h-14 flex-col items-center justify-center gap-0.5 text-[11px] font-medium', active(n.href) ? 'text-text' : 'text-text-3')}
          >
            <n.icon size={20} strokeWidth={1.5} aria-hidden />
            {n.label}
            {n.badge && badgeOf(n.badge) > 0 ? (
              <span className="num absolute right-[22%] top-1.5 rounded-full bg-gold px-1 text-[10px] leading-4 text-on-brand">{badgeOf(n.badge)}</span>
            ) : null}
          </Link>
        ))}
        <button type="button" onClick={() => setMore(true)} className="flex h-14 flex-col items-center justify-center gap-0.5 text-[11px] font-medium text-text-3">
          <MoreHorizontal size={20} strokeWidth={1.5} aria-hidden /> More
        </button>
      </nav>
      <Sheet open={more} onOpenChange={setMore} title="More">
        <div className="flex flex-col p-3">
          {[...MORE_ITEMS, ...nav2.filter((n) => !TABS.includes(n.href))].map((n) => (
            <Link key={n.href} href={n.href} onClick={() => setMore(false)} className="flex h-12 items-center gap-3 rounded-[var(--radius-sm)] px-3 text-[15px] hover:bg-surface-2">
              <n.icon size={20} strokeWidth={1.5} /> {n.label}
              {'badge' in n && n.badge && badgeOf(n.badge as BadgeKey) > 0 ? <span className="num ml-auto rounded-full bg-gold px-1.5 text-[11px] leading-5 text-on-brand">{badgeOf(n.badge as BadgeKey)}</span> : null}
            </Link>
          ))}
        </div>
      </Sheet>
      <CommandPalette items={items} open={cmd} onOpenChange={setCmd} />
    </div>
  );
}
