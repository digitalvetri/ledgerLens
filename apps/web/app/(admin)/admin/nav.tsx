'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@ledgerlens/ui';

const TABS = [
  ['/admin', 'Overview'],
  ['/admin/users', 'Users'],
  ['/admin/firms', 'Firms'],
  ['/admin/audit', 'Audit log'],
  ['/admin/system', 'System'],
] as const;

export function AdminNav() {
  const path = usePathname();
  const active = (h: string) => (h === '/admin' ? path === '/admin' : path.startsWith(h));
  return (
    <nav aria-label="Admin" className="mx-auto flex max-w-[1400px] gap-1 overflow-x-auto px-4 sm:px-6">
      {TABS.map(([href, label]) => (
        <Link key={href} href={href} aria-current={active(href) ? 'page' : undefined} className={cn('-mb-px flex h-11 items-center whitespace-nowrap border-b-2 px-3 text-sm font-medium', active(href) ? 'border-text text-text' : 'border-transparent text-text-3 hover:text-text')}>
          {label}
        </Link>
      ))}
    </nav>
  );
}
