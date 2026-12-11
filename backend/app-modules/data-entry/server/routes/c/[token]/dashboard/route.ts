import { clientDashboardHtml } from '../../../../clientDashboardLink';
import { resolveShare, shareGate } from '../../../../../../reports/server/share-access';

/** The Client dashboard page behind a live client link (framed by /c/[token]). Sandboxed: its script never acts as the app. */
export async function GET(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const l = await resolveShare(token);
  if (!l || (await shareGate(l)) !== 'open') return new Response('This link is no longer active.', { status: 404 });
  const html = await clientDashboardHtml(l);
  if (!html) return new Response('Your accounts are not ready yet.', { status: 404 });
  return new Response(html, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'private, no-store',
      'Content-Security-Policy': "sandbox allow-scripts allow-modals allow-downloads allow-popups; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; frame-ancestors 'self'",
      'X-Robots-Tag': 'noindex',
    },
  });
}
