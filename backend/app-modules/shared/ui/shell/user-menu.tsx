'use client';
import * as React from 'react';
import { DropdownMenu as M } from 'radix-ui';
import { Check, ChevronDown, LogOut } from 'lucide-react';
import { authClient } from '../../../auth/ui/auth-client';

export function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('');
}

export function UserMenu({ user, firms, currentFirmId, role, accountHref = '/settings/security', accountLabel = 'My account · password & 2FA' }: { user: { name: string; email: string }; firms: { id: string; name: string }[]; currentFirmId: string; role: string; accountHref?: string; accountLabel?: string }) {
  const item = 'flex h-10 cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-3 text-sm text-text outline-none data-[highlighted]:bg-surface-2';
  return (
    <M.Root>
      <M.Trigger aria-label="Account menu" className="group flex h-11 items-center gap-2.5 rounded-full pl-1 pr-2 outline-none transition hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-gold">
        <span className="grid size-9 shrink-0 place-items-center rounded-full bg-[var(--brass)] text-[13px] font-semibold text-white">{initials(user.name || user.email)}</span>
        <span className="hidden max-w-[160px] truncate text-[14px] font-medium text-text md:inline">{user.name || user.email}</span>
        <ChevronDown size={16} className="hidden text-text-3 transition group-data-[state=open]:rotate-180 md:block" aria-hidden />
      </M.Trigger>
      <M.Portal>
        <M.Content align="end" sideOffset={6} className="ll-pop z-50 min-w-64 rounded-[var(--radius)] border border-line bg-surface p-1.5 shadow-[var(--shadow-overlay)]">
          <div className="px-3 py-2">
            <div className="text-sm font-medium text-text">{user.name}</div>
            <div className="text-[13px] text-text-3">{user.email} · {role}</div>
          </div>
          <M.Separator className="my-1 h-px bg-line" />
          {firms.length > 1 ? (
            <>
              <M.Label className="micro px-3 py-1.5">Switch firm</M.Label>
              {firms.map((f) => (
                <M.Item
                  key={f.id}
                  className={item}
                  onSelect={async () => {
                    await fetch('/api/me/firm', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ firmId: f.id }) });
                    window.location.href = '/dashboard';
                  }}
                >
                  <span className="w-4">{f.id === currentFirmId ? <Check size={14} /> : null}</span>
                  {f.name}
                </M.Item>
              ))}
              <M.Separator className="my-1 h-px bg-line" />
            </>
          ) : null}
          <M.Item className={item} onSelect={() => (window.location.href = accountHref)}>{accountLabel}</M.Item>
          <M.Item
            className={item}
            onSelect={async () => {
              await authClient.signOut();
              window.location.href = '/sign-in';
            }}
          >
            <LogOut size={14} strokeWidth={1.5} /> Sign out
          </M.Item>
        </M.Content>
      </M.Portal>
    </M.Root>
  );
}
