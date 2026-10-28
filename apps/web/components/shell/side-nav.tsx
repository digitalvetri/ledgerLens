'use client';
import * as React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { ChevronsLeft, LogOut } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { brand } from '@ledgerlens/config/brand';
import { cn } from '@ledgerlens/ui';
import { authClient } from '@/lib/auth-client';
import { initials } from './user-menu';

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  badge?: number;
  exact?: boolean;
}

export async function signOutAndLeave() {
  await authClient.signOut();
  window.location.href = '/sign-in';
}

/**
 * Dark sidebar (Modern SaaS shell) shared by the customer app and the admin console.
 * Desktop: 248px, collapsible to an icon rail. Tablet: icon rail. Mobile: hidden (bottom tabs / drawer instead).
 */
export function SideNav({
  sections,
  user,
  subtitle,
  collapsed,
  onToggle,
  rail,
  footerExtra,
}: {
  sections: { title?: string; items: NavItem[] }[];
  user: { name: string; email: string; roleLabel: string };
  subtitle?: string;
  collapsed?: boolean;
  onToggle?: () => void;
  rail?: boolean;
  footerExtra?: React.ReactNode;
}) {
  const path = usePathname();
  const isRail = rail || collapsed;
  const active = (n: NavItem) => (n.exact ? path === n.href : path === n.href || path.startsWith(n.href + '/'));
  return (
    <nav aria-label="Main" className="flex h-full flex-col bg-nav-bg text-nav-text">
      <Link href={sections[0]?.items[0]?.href ?? '/'} className={cn('flex h-16 shrink-0 items-center gap-3 border-b border-nav-line px-5', isRail && 'justify-center px-0')}>
        <span aria-hidden className="grid size-8 place-items-center rounded-[10px] bg-gold text-[15px] font-bold text-on-brand">L</span>
        {!isRail ? (
          <span className="min-w-0">
            <span className="block truncate text-[15px] font-semibold text-nav-active">{brand.name}</span>
            {subtitle ? <span className="block truncate text-[11px] font-medium uppercase tracking-[0.08em] text-nav-muted">{subtitle}</span> : null}
          </span>
        ) : null}
      </Link>
      <div className="flex-1 overflow-y-auto px-3 py-4">
        {sections.map((sec, i) => (
          <div key={i} className="mb-5">
            {sec.title && !isRail ? <div className="px-3 pb-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-nav-muted">{sec.title}</div> : null}
            <ul className="flex flex-col gap-0.5">
              {sec.items.map((n) => (
                <li key={n.href}>
                  <Link
                    href={n.href}
                    aria-current={active(n) ? 'page' : undefined}
                    title={isRail ? n.label : undefined}
                    className={cn(
                      'relative flex h-10 items-center gap-3 rounded-[8px] px-3 text-[14px] font-medium transition-colors duration-[var(--dur)]',
                      active(n) ? 'bg-nav-bg-2 text-nav-active' : 'text-nav-text hover:bg-nav-bg-2/60 hover:text-nav-active',
                      isRail && 'justify-center px-0',
                    )}
                  >
                    {active(n) ? <span aria-hidden className="absolute inset-y-2 left-0 w-[3px] rounded-r bg-nav-accent" /> : null}
                    <n.icon size={18} strokeWidth={1.75} aria-hidden className={active(n) ? 'text-nav-accent' : ''} />
                    <span className={cn('truncate', isRail && 'sr-only')}>{n.label}</span>
                    {n.badge ? (
                      <span className={cn('num ml-auto min-w-5 rounded-full bg-gold px-1.5 text-center text-[11px] font-semibold leading-5 text-on-brand', isRail && 'absolute right-1 top-1 ml-0')} aria-label={`${n.badge} waiting`}>
                        {n.badge}
                      </span>
                    ) : null}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <div className="border-t border-nav-line p-3">
        {footerExtra}
        <div className={cn('flex items-center gap-3 rounded-[10px] p-2', isRail && 'flex-col')}>
          <span className="grid size-9 shrink-0 place-items-center rounded-full bg-nav-bg-2 text-[12px] font-semibold text-nav-active" aria-hidden>
            {initials(user.name || user.email)}
          </span>
          {!isRail ? (
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-semibold text-nav-active">{user.name}</span>
              <span className="block truncate text-[12px] text-nav-muted">{user.roleLabel}</span>
            </span>
          ) : null}
          <button type="button" onClick={signOutAndLeave} title="Log out" aria-label="Log out" className="grid size-9 shrink-0 place-items-center rounded-[8px] text-nav-muted hover:bg-nav-bg-2 hover:text-nav-active">
            <LogOut size={17} strokeWidth={1.75} />
          </button>
        </div>
        {onToggle && !rail ? (
          <button type="button" onClick={onToggle} className={cn('mt-1 hidden h-9 w-full items-center gap-2 rounded-[8px] px-3 text-[12px] text-nav-muted hover:bg-nav-bg-2 hover:text-nav-active lg:flex', collapsed && 'justify-center px-0')} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}>
            <ChevronsLeft size={15} className={cn(collapsed && 'rotate-180')} /> {!collapsed && 'Collapse'}
          </button>
        ) : null}
      </div>
    </nav>
  );
}
