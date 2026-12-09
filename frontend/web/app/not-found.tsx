import Link from 'next/link';

export default function NotFound() {
  return (
    <main id="main" className="grid min-h-dvh place-items-center bg-bg px-4">
      <div className="text-center">
        <p className="num text-sm text-text-3">404</p>
        <h1 className="mt-2 text-2xl font-semibold">Not found</h1>
        <p className="mt-2 text-text-2">This page doesn&apos;t exist, or you don&apos;t have access to it.</p>
        <Link href="/dashboard" className="mt-6 inline-flex h-11 items-center rounded-[var(--radius-sm)] bg-gold px-4 text-sm font-medium text-on-brand shadow-sm">Go to dashboard</Link>
      </div>
    </main>
  );
}
