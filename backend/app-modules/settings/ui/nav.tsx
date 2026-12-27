'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@ledgerlens/ui';

const TABS = [
  ['/settings', 'Firm profile'],
  ['/settings/members', 'Members & roles'],
  ['/settings/api-keys', 'API keys'],
  ['/settings/whatsapp', 'WhatsApp'],
  ['/settings/connections', 'Connections'],
  ['/settings/extraction', 'Extraction'],
  ['/settings/retention', 'Data retention'],
  ['/settings/security', 'Security'],
  ['/settings/audit', 'Audit log'],
] as const;

export function SettingsNav() {
  const path = usePathname();
  return (
    <nav aria-label="Settings" className="inline-flex max-w-full gap-1 overflow-x-auto rounded-full border border-line bg-surface p-1 shadow-[var(--shadow-card)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      {TABS.map(([href, label]) => (
        <Link
          key={href}
          href={href}
          aria-current={path === href ? 'page' : undefined}
          className={cn('flex h-9 shrink-0 items-center whitespace-nowrap rounded-full px-4 text-sm font-medium transition-colors', path === href ? 'bg-surface-2 text-text shadow-[inset_0_0_0_1px_var(--line-strong)]' : 'text-text-3 hover:text-text')}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
