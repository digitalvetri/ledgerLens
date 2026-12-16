const BASE = 'https://app.invalid';

/** Where to go after sign-in: a page of this app only. Anything a browser would open on another site becomes /dashboard. */
export function safeNext(n: string | null | undefined): string {
  if (!n || !n.startsWith('/')) return '/dashboard';
  try {
    // Parsed the way a browser does it: "/\evil.com" and "/<tab>/evil.com" are other sites, not paths.
    const u = new URL(n, BASE);
    const path = u.pathname + u.search + u.hash;
    // "/.//evil.com" stays on this site when parsed, but leaves the path "//evil.com".
    return u.origin === BASE && !path.startsWith('//') ? path : '/dashboard';
  } catch {
    return '/dashboard';
  }
}
