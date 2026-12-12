import type { Metadata, Viewport } from 'next';
import { Bricolage_Grotesque, IBM_Plex_Mono, Manrope } from 'next/font/google';
import { cookies } from 'next/headers';
import { brand } from '@ledgerlens/config/brand';
import { ToastProvider } from '@ledgerlens/ui';
import './globals.css';

const body = Manrope({ subsets: ['latin'], variable: '--font-body', display: 'swap' });
const display = Bricolage_Grotesque({ subsets: ['latin'], variable: '--font-display', display: 'swap' });
const mono = IBM_Plex_Mono({ subsets: ['latin'], weight: ['400', '500', '600'], variable: '--font-mono-face', display: 'swap' });

export const metadata: Metadata = {
  title: { default: `${brand.name} — UPI screenshots to a reconciled ledger`, template: `%s · ${brand.name}` },
  description: brand.tagline,
  metadataBase: new URL(process.env.APP_URL ?? 'http://localhost:3000'),
  openGraph: { title: brand.name, description: brand.tagline, type: 'website' },
};
export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#EEF3FC' },
    { media: '(prefers-color-scheme: dark)', color: '#0A1226' },
  ],
};


export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Saved theme is applied server-side (no inline script); "system" falls through to the CSS media query.
  const saved = (await cookies()).get('ll_theme')?.value;
  const theme = saved === 'light' || saved === 'dark' ? saved : undefined;
  return (
    <html lang="en-IN" data-theme={theme} className={`${body.variable} ${display.variable} ${mono.variable}`} suppressHydrationWarning>
      <body>
        <ToastProvider>{children}</ToastProvider>
        <div aria-hidden className="app-watermark">{brand.watermark}</div>
      </body>
    </html>
  );
}
