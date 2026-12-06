import type { Metadata } from 'next';

export const metadata: Metadata = { robots: { index: false, follow: false, nocache: true }, referrer: 'no-referrer' };

/** Public client reports: outside the app shell, always the light Sovereign theme, no tracking. */
export default function ShareLayout({ children }: { children: React.ReactNode }) {
  return (
    <div data-theme="light" className="min-h-dvh bg-bg text-text">
      {children}
    </div>
  );
}
