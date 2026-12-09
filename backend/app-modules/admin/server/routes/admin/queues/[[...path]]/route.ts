import { getSession, isSuperAdmin } from '../../../../../../shared/server/context';

export const dynamic = 'force-dynamic';

/** Bull Board, embedded behind super-admin auth: proxies to the worker's internal-only admin server. */
async function proxy(req: Request) {
  const s = await getSession();
  if (!s || !isSuperAdmin(s.user)) return new Response('Not found', { status: 404 });
  const url = new URL(req.url);
  const target = `${process.env.WORKER_ADMIN_URL ?? 'http://127.0.0.1:3101'}${url.pathname}${url.search}`;
  const r = await fetch(target, { method: req.method, headers: { 'content-type': req.headers.get('content-type') ?? '' }, body: ['GET', 'HEAD'].includes(req.method) ? undefined : await req.text(), redirect: 'manual' });
  const headers = new Headers(r.headers);
  headers.delete('content-encoding');
  headers.delete('content-length');
  headers.set('x-frame-options', 'SAMEORIGIN');
  headers.set('cache-control', 'no-store');
  return new Response(r.body, { status: r.status, headers });
}
export { proxy as GET, proxy as POST, proxy as PUT, proxy as DELETE, proxy as PATCH };
