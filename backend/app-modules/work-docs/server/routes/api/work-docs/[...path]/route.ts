/**
 * /api/work-docs/* — every Document formats endpoint (the AuditOS /api/workstation-docs, /api/quotations,
 * /api/engagement-letters and /api/service-master surfaces, same paths under this prefix, plus /clients and /me).
 * One request = one firm-scoped (RLS) transaction; the ported routes run on the small Express-style router
 * (data-entry/server/lib/router.ts) and answer in the AuditOS envelope ({ data } / { error: { code, message } }).
 * PDF / DOCX downloads are served here too, so they need the same signed-in member as everything else.
 */
import { apiFirm, clientIp, HttpError } from '../../../../../../shared/server/context';
import { envelope, knownError, PREFIX, runRoutes, toReq } from '../../../../lib/dispatch';
import { fontResponse } from '../../../../lib/fonts';

async function handle(request: Request): Promise<Response> {
  try {
    const path = new URL(request.url).pathname.slice(PREFIX.length);
    const c = await apiFirm('read');
    if (request.method === 'GET' && path.startsWith('/fonts/')) return fontResponse(path.slice('/fonts/'.length));
    if (request.method === 'GET' && path === '/me') {
      return Response.json({
        data: {
          user: { id: c.user.id, name: c.user.name ?? null, email: c.user.email ?? null },
          role: { code: c.impersonating ? 'viewer' : c.role, name: c.role },
          firm: { id: c.firmId, name: c.firm.name ?? null },
          employee: null,
        },
      });
    }
    const req = await toReq(request, { userId: c.user.id, firmId: c.firmId, role: c.role, impersonating: c.impersonating }, await clientIp());
    if (req instanceof Response) return req;
    return await c.db((tx) => runRoutes(tx, req));
  } catch (e) {
    if (e instanceof HttpError) return envelope(e.status, e.status === 401 ? 'unauthenticated' : 'forbidden', e.message);
    const known = knownError(e);
    if (known) return known;
    console.error('[work-docs]', request.method, new URL(request.url).pathname, e);
    return envelope(500, 'internal', 'Something went wrong.');
  }
}

export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
