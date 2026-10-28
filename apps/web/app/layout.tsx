import type { Metadata, Viewport } from 'next';
import { Geist, Geist_Mono } from 'next/font/google';
import { cookies } from 'next/headers';
import { brand } from '@ledgerlens/config/brand';
import { ToastProvider } from '@ledgerlens/ui';
import './globals.css';

const geist = Geist({ subsets: ['latin'], variable: '--font-geist', display: 'swap' });
const geistMono = Geist_Mono({ subsets: ['latin'], variable: '--font-geist-mono', display: 'swap' });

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
    { media: '(prefers-color-scheme: light)', color: '#FAFAF7' },
    { media: '(prefers-color-scheme: dark)', color: '#0C0D0F' },
  ],
};


export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Saved theme is applied server-side (no inline script); "system" falls through to the CSS media query.
  const saved = (await cookies()).get('ll_theme')?.value;
  const theme = saved === 'light' || saved === 'dark' ? saved : undefined;
  return (
    <html lang="en-IN" data-theme={theme} className={`${geist.variable} ${geistMono.variable}`} suppressHydrationWarning>
      <body>
        <ToastProvider>{children}</ToastProvider>
      </body>
    </html>
  );
}
