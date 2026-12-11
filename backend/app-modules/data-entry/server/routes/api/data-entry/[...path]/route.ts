/**
 * /api/data-entry/* — every Data entry endpoint (the AuditOS /api/bookkeeping/* surface, same paths).
 * One request = one firm-scoped (RLS) transaction; the AuditOS routes run unchanged on the small Express-style
 * router in lib/router.ts, and answer in the AuditOS envelope ({ data } / { error: { code, message } }).
 */
import { apiFirm, clientIp, HttpError } from '../../../../../../shared/server/context';
import { envelope, knownError, runRoutes, toReq } from '../../../../lib/dispatch';

async function handle(request: Request): Promise<Response> {
  try {
    const c = await apiFirm('read');
    const req = await toReq(request, { userId: c.user.id, firmId: c.firmId, role: c.role, impersonating: c.impersonating, space: request.headers.get('x-books-space') === 'auditos' || new URL(request.url).searchParams.get('space') === 'auditos' ? 'auditos' : 'data_entry' }, await clientIp());
    if (req instanceof Response) return req;
    const res = await c.db((tx) => runRoutes(tx, req));
    for (const fn of req.afterCommit ?? []) await fn();
    return res;
  } catch (e) {
    if (e instanceof HttpError) return envelope(e.status, e.status === 401 ? 'unauthenticated' : 'forbidden', e.message);
    const known = knownError(e);
    if (known) return known;
    console.error('[data-entry]', request.method, new URL(request.url).pathname, e);
    return envelope(500, 'internal', 'Something went wrong.');
  }
}

export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
