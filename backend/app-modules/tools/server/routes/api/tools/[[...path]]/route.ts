/**
 * /api/tools/*, /api/tool-jobs/* and /api/tool-documents/* — every Tools endpoint (the source project's surface, same
 * paths). One request = one firm-scoped (RLS) transaction; the ported routes run on Books' Express-style router
 * (data-entry/server/lib/router.ts) and answer in the { data } / { error: { code, message } } envelope. Tool runs start
 * after the transaction commits (lib/dispatch.ts).
 */
import { apiFirm, clientIp, HttpError } from '../../../../../../shared/server/context';
import { dispatch, envelope } from '../../../../lib/dispatch';

export const runtime = 'nodejs';
// Office/PDF conversions and OCR can take a while; uploads go up to 50 MB.
export const maxDuration = 300;

async function handle(request: Request): Promise<Response> {
  try {
    const c = await apiFirm('read');
    return await dispatch(request, { userId: c.user.id, firmId: c.firmId, role: c.role, impersonating: c.impersonating }, await clientIp(), c.db);
  } catch (e) {
    if (e instanceof HttpError) return envelope(e.status, e.status === 401 ? 'unauthenticated' : 'forbidden', e.message);
    console.error('[tools]', request.method, new URL(request.url).pathname, e);
    return envelope(500, 'internal', 'Something went wrong.');
  }
}

export const GET = handle;
export const POST = handle;
export const DELETE = handle;
