import { NextResponse, type NextRequest } from 'next/server';

/** §15 security headers + per-request CSP nonce (no inline scripts except nonce). */
export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
  const dev = process.env.NODE_ENV === 'development';
  const s3 = process.env.S3_PUBLIC_ORIGIN ?? (process.env.S3_ENDPOINT ? new URL(process.env.S3_ENDPOINT).origin : '');
  const csp = [
    `default-src 'self'`,
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ''}`,
    `style-src 'self' 'unsafe-inline'`, // inline style attributes (Radix positioning, charts); no inline scripts
    `img-src 'self' blob: data: ${s3}`,
    `font-src 'self' data:`,
    `connect-src 'self'${dev ? ' ws:' : ''}`,
    `object-src 'none'`,
    `base-uri 'self'`,
    `form-action 'self' https://accounts.google.com`,
    `frame-ancestors 'self'`, // same-origin only: the PDF proof viewer embeds /api/captures/…/image
    // Not when the app itself is served over http (a local build opened from another device on the Wi-Fi): there is no https to move to.
    dev || process.env.APP_URL?.startsWith('http://') ? '' : 'upgrade-insecure-requests',
  ]
    .filter(Boolean)
    .join('; ');

  const reqHeaders = new Headers(request.headers);
  reqHeaders.set('x-nonce', nonce);
  reqHeaders.set('x-pathname', request.nextUrl.pathname + request.nextUrl.search);
  const res = NextResponse.next({ request: { headers: reqHeaders } });
  // The Data entry client dashboard is a self-contained HTML file (inline script) shown in a sandboxed frame; its route
  // sends its own, stricter policy (sandbox, default-src 'none', nothing loaded from anywhere), which must not be replaced.
  // The same page behind a client's live link (/c/[token]/dashboard) and in a User login's Reports (/api/my/report) does the same.
  const ownPolicy = /^\/api\/data-entry\/companies\/[^/]+\/client-dashboard\/view$/.test(request.nextUrl.pathname) || /^\/c\/[^/]+\/dashboard$/.test(request.nextUrl.pathname) || request.nextUrl.pathname === '/api/my/report';
  if (!ownPolicy)
    res.headers.set('Content-Security-Policy', csp);
  res.headers.set('X-Frame-Options', 'SAMEORIGIN');
  res.headers.set('X-Content-Type-Options', 'nosniff');
  // Public client reports (/c/[token]): the token must never leak via Referer, and pages are never indexed.
  const isShare = request.nextUrl.pathname.startsWith('/c/');
  res.headers.set('Referrer-Policy', isShare ? 'no-referrer' : 'strict-origin-when-cross-origin');
  if (isShare) {
    res.headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
    res.headers.set('Cache-Control', 'private, no-store');
  }
  res.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (!dev) res.headers.set('Strict-Transport-Security', 'max-age=63072000; includeSubDomains; preload');
  return res;
}

export const config = {
  matcher: [
    {
      // All of /_next/ is skipped: proxying the dev hot-reload websocket (/_next/webpack-hmr) breaks it and makes the
      // page reload in a loop.
      source: '/((?!_next/|favicon.ico|api/webhooks|api/health|admin/queues).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};
