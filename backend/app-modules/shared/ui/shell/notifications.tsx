'use client';
import * as React from 'react';
import { useRouter } from 'next/navigation';
import { DropdownMenu as M } from 'radix-ui';
import { Bell, ChevronRight } from 'lucide-react';

export interface AppNotification {
  id: string;
  title: string;
  body: string;
  href: string;
}

/** Top-bar bell: things that need attention (today: clients with bank transactions missing proof this month). */
export function Notifications({ items }: { items: AppNotification[] }) {
  const router = useRouter();
  const n = items.length;
  return (
    <M.Root>
      <M.Trigger aria-label={n ? `Notifications, ${n} new` : 'Notifications'} className="relative grid size-10 place-items-center rounded-full bg-surface-2 text-text-2 outline-none transition hover:bg-line hover:text-text focus-visible:ring-2 focus-visible:ring-gold">
        <Bell size={18} strokeWidth={1.5} aria-hidden />
        {n ? <span className="num absolute -right-1 -top-1 min-w-5 rounded-full bg-[var(--hero-btn)] px-1 text-center text-[10px] font-semibold leading-5 text-[var(--hero-btn-fg)] ring-2 ring-surface">{n > 9 ? '9+' : n}</span> : null}
      </M.Trigger>
      <M.Portal>
        <M.Content align="end" sideOffset={6} className="ll-pop z-50 w-[min(360px,calc(100vw-24px))] rounded-[var(--radius)] border border-line bg-surface p-1.5 shadow-[var(--shadow-overlay)]">
          <div className="px-3 py-2 text-sm font-medium text-text">Notifications</div>
          <M.Separator className="my-1 h-px bg-line" />
          {n ? (
            <div className="max-h-[60dvh] overflow-y-auto">
              {items.map((it) => (
                <M.Item
                  key={it.id}
                  onSelect={() => router.push(it.href)}
                  className="flex cursor-pointer items-start gap-3 rounded-[var(--radius-sm)] px-3 py-2.5 outline-none data-[highlighted]:bg-surface-2"
                >
                  <span aria-hidden className="mt-1.5 size-2 shrink-0 rounded-full bg-gold" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-text">{it.title}</span>
                    <span className="block text-[13px] text-text-2">{it.body}</span>
                  </span>
                  <ChevronRight size={16} className="mt-1 shrink-0 text-text-3" aria-hidden />
                </M.Item>
              ))}
            </div>
          ) : (
            <p className="px-3 py-6 text-center text-sm text-text-3">You’re all caught up.</p>
          )}
        </M.Content>
      </M.Portal>
    </M.Root>
  );
}
