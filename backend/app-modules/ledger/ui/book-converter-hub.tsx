import Link from 'next/link';
import { FolderOpen } from 'lucide-react';
import { PageHeader } from '@ledgerlens/ui';

/** Book converter home: a grid of tool cards. Each card opens its own page under /book-converter. */
const TOOLS = [
  {
    href: '/book-converter/day-book',
    badge: 'BOOK→CSV',
    title: 'Day book / bank book',
    desc: 'Excel, CSV or bank PDF → Ledgers + Vouchers files for Books',
  },
  {
    href: '/book-converter/sales',
    badge: 'BILL→SALES',
    title: 'Sales invoices',
    desc: 'Invoice photos or PDFs → Sales.xlsx for Import → Sales register',
  },
  {
    href: '/book-converter/purchase',
    badge: 'BILL→PUR',
    title: 'Purchase bills',
    desc: 'Supplier bill photos or PDFs → Purchase.xlsx for Import → Purchase register',
  },
];

export function BookConverterHub() {
  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <PageHeader title="Book converter" meta="Pick what the client gave you. The files you make are saved in Documents, ready to import in Books." />
        <Link href="/book-converter/documents" className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-md border border-line bg-surface px-3 text-[13px] font-medium text-text hover:border-gold/60">
          <FolderOpen size={14} /> Documents
        </Link>
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {TOOLS.map((t) => (
          <Link
            key={t.href}
            href={t.href}
            className="group flex items-start gap-3 rounded-[var(--radius)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] transition-colors hover:border-gold/60 hover:bg-surface-2"
          >
            <span className="flex h-10 w-12 shrink-0 items-center justify-center rounded-md bg-gold-tint font-mono text-[8px] font-semibold tracking-tight text-gold">
              {t.badge}
            </span>
            <span className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="text-[14px] font-semibold text-text">{t.title}</span>
              <span className="text-[12.5px] leading-snug text-text-3">{t.desc}</span>
              <span className="mt-2 text-[12.5px] font-medium text-gold">
                Open <span className="inline-block transition-transform group-hover:translate-x-0.5">→</span>
              </span>
            </span>
          </Link>
        ))}
      </div>
    </div>
  );
}
