'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@ledgerlens/ui';

const TABS = [
  ['/settings', 'Firm profile'],
  ['/settings/members', 'Members & roles'],
  ['/settings/api-keys', 'API keys'],
  ['/settings/whatsapp', 'WhatsApp'],
  ['/settings/extraction', 'Extraction'],
  ['/settings/retention', 'Data retention'],
  ['/settings/security', 'Security'],
  ['/settings/audit', 'Audit log'],
] as const;

export function SettingsNav() {
  const path = usePathname();
  return (
    <nav aria-label="Settings" className="flex gap-1 overflow-x-auto border-b border-line">
      {TABS.map(([href, label]) => (
        <Link
          key={href}
          href={href}
          aria-current={path === href ? 'page' : undefined}
          className={cn('-mb-px flex h-11 items-center whitespace-nowrap border-b-2 px-3 text-sm font-medium', path === href ? 'border-text text-text' : 'border-transparent text-text-3 hover:text-text')}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
