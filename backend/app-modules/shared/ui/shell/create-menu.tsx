'use client';
import * as React from 'react';
import { useRouter } from 'next/navigation';
import { DropdownMenu as M } from 'radix-ui';
import { MessageCircle, Plus, UserPlus } from 'lucide-react';

const ITEMS = [
  { href: '/clients?new=1', label: 'New client', hint: 'Add a client by hand', icon: UserPlus },
  { href: '/clients/groups', label: 'Map WhatsApp groups', hint: 'Link groups to clients', icon: MessageCircle },
];

/** Top-bar "+ Create": the common things to start, one click away. */
export function CreateMenu() {
  const router = useRouter();
  return (
    <M.Root>
      <M.Trigger className="inline-flex h-10 items-center gap-1.5 ll-grad rounded-full px-3 text-[14px] font-semibold shadow-[var(--shadow-card)] outline-none transition hover:brightness-110 focus-visible:ring-2 focus-visible:ring-gold sm:px-4">
        <Plus size={18} strokeWidth={2.25} aria-hidden />
        <span className="hidden sm:inline">Create</span>
        <span className="sr-only sm:hidden">Create</span>
      </M.Trigger>
      <M.Portal>
        <M.Content align="end" sideOffset={8} className="ll-pop z-50 w-72 rounded-[var(--radius)] border border-line bg-surface p-1.5 shadow-[var(--shadow-overlay)]">
          {ITEMS.map((it) => (
            <M.Item
              key={it.href}
              onSelect={() => router.push(it.href)}
              className="flex cursor-pointer items-center gap-3 rounded-[var(--radius-sm)] px-3 py-2.5 outline-none data-[highlighted]:bg-surface-2"
            >
              <span className="grid size-8 shrink-0 place-items-center rounded-full bg-gold-tint text-[var(--link)]">
                <it.icon size={16} aria-hidden />
              </span>
              <span className="min-w-0">
                <span className="block text-sm font-medium text-text">{it.label}</span>
                <span className="block text-[12px] text-text-3">{it.hint}</span>
              </span>
            </M.Item>
          ))}
        </M.Content>
      </M.Portal>
    </M.Root>
  );
}
