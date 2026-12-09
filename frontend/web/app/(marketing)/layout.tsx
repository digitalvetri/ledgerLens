import { BrandMark } from '@ledgerlens/modules/shared/ui/brand-mark';
import Link from 'next/link';
import { brand } from '@ledgerlens/config/brand';
import './ledger-brass.css';

export default function MarketingLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="theme-ledger-brass flex min-h-dvh flex-col bg-bg text-text">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-50 focus:bg-surface focus:px-3 focus:py-2">Skip to content</a>
      <header className="sticky top-0 z-30 border-b border-line/60 bg-bg/90 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-[1200px] items-center gap-6 px-4 sm:px-6">
          <Link href="/" className="flex items-center gap-2 font-semibold tracking-tight">
            <BrandMark />
          </Link>
          <nav aria-label="Primary" className="hidden items-center gap-6 text-sm text-text-2 md:flex">
            <Link href="/#how" className="hover:text-text">Product</Link>
            <Link href="/pricing" className="hover:text-text">Pricing</Link>
            <Link href="/security" className="hover:text-text">Security</Link>
            <Link href="/faq" className="hover:text-text">FAQ</Link>
          </nav>
          <div className="ml-auto flex items-center gap-2">
            <Link href="/sign-in" className="inline-flex h-11 items-center px-3 text-sm font-medium text-text-2 hover:text-text">Sign in</Link>
            <Link href="/sign-up" className="hidden h-10 items-center rounded-[var(--radius-sm)] bg-gold px-4 text-sm font-medium text-on-brand shadow-sm sm:inline-flex">Get started</Link>
          </div>
        </div>
      </header>
      <main id="main" className="flex-1">{children}</main>
      <footer className="border-t border-line">
        <div className="mx-auto flex max-w-[1200px] flex-col gap-4 px-4 py-10 text-sm text-text-3 sm:flex-row sm:items-center sm:px-6">
          <span>© {new Date().getFullYear()} {brand.owner}. {brand.name} is built in India; data is stored in India.</span>
          <nav aria-label="Legal" className="flex gap-5 sm:ml-auto">
            <Link href="/security" className="hover:text-text">Security</Link>
            <Link href="/privacy" className="hover:text-text">Privacy</Link>
            <Link href="/terms" className="hover:text-text">Terms</Link>
            <a href={`mailto:${brand.supportEmail}`} className="hover:text-text">Contact</a>
          </nav>
        </div>
      </footer>
    </div>
  );
}
