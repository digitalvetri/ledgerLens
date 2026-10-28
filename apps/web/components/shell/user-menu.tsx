'use client';
import * as React from 'react';
import { DropdownMenu as M } from 'radix-ui';
import { Check, LogOut } from 'lucide-react';
import { authClient } from '@/lib/auth-client';

export function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('');
}

export function UserMenu({ user, firms, currentFirmId, role, accountHref = '/settings/security' }: { user: { name: string; email: string }; firms: { id: string; name: string }[]; currentFirmId: string; role: string; accountHref?: string }) {
  const item = 'flex h-10 cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-3 text-sm text-text outline-none data-[highlighted]:bg-surface-2';
  return (
    <M.Root>
      <M.Trigger aria-label="Account menu" className="grid size-11 place-items-center rounded-full">
        <span className="grid size-9 place-items-center rounded-full bg-gold text-[12px] font-semibold text-on-brand">{initials(user.name || user.email)}</span>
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
          <M.Item className={item} onSelect={() => (window.location.href = accountHref)}>My account · password & 2FA</M.Item>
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
