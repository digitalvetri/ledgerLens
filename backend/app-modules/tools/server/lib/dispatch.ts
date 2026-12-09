/**
 * One Tools request, start to finish — the same path Books takes (data-entry/server/lib/dispatch.ts): build the
 * router request from a web Request, run the routes inside the firm's RLS transaction with the Prisma-style data
 * layer bound to it, and turn failures into the { error: { code, message } } envelope.
 *
 * Tool runs are started only after that transaction has committed (`afterCommit`), so the background runner — which
 * opens its own short firm-scoped transactions — always finds the job row it was given.
 * Used by the /api/tools, /api/tool-jobs and /api/tool-documents routes and by the tests.
 */
import { withFirm, type Tx } from '@ledgerlens/db';
import { runWithDb } from '../../../data-entry/server/lib/prisma';
import { envelope, knownError } from '../../../data-entry/server/lib/dispatch';
import type { Req } from '../../../data-entry/server/lib/router';
import type { Session } from './auth';
import { toolsRouter } from '../routes';
import { collectAfterCommit } from './afterCommit';

export { envelope, knownError };

/** Router paths are the URL path without `/api` (e.g. /tools/uploads, /tool-documents/:id). */
export const API_PREFIX = '/api';

export async function toReq(request: Request, session: Session, ip: string | null): Promise<Req | Response> {
  const url = new URL(request.url);
  const req: Req = {
    method: request.method,
    path: url.pathname.startsWith(API_PREFIX) ? url.pathname.slice(API_PREFIX.length) : url.pathname,
    params: {} as Req['params'],
    query: Object.fromEntries(url.searchParams.entries()),
    body: undefined,
    session,
    ip,
    headers: Object.fromEntries(request.headers.entries()),
    raw: request,
  };
  const ct = request.headers.get('content-type') ?? '';
  if (request.method !== 'GET' && request.method !== 'DELETE' && ct.includes('application/json')) {
    const text = await request.text();
    try {
      req.body = text ? JSON.parse(text) : {};
    } catch {
      return envelope(400, 'validation', 'The request body is not valid JSON.');
    }
  }
  return req;
}

/** Runs the routes in `tx` (the caller's firm-scoped transaction). */
export function runRoutes(tx: Tx, req: Req): Promise<Response> {
  const s = req.session!;
  return runWithDb({ tx, firmId: s.firmId, userId: s.userId }, () => toolsRouter.handle(req));
}

/**
 * The whole request: firm transaction (`db`, normally the FirmContext's), error envelope, then the after-commit
 * tasks (tool runs). `db` defaults to withFirm for the session's firm.
 */
export async function dispatch(
  request: Request,
  session: Session,
  ip: string | null,
  db: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T> = (fn) => withFirm(session.firmId, fn, { userId: session.userId }),
): Promise<Response> {
  const tasks: (() => void)[] = [];
  let res: Response;
  try {
    const req = await toReq(request, session, ip);
    if (req instanceof Response) return req;
    res = await collectAfterCommit(tasks, () => db((tx) => runRoutes(tx, req)));
  } catch (e) {
    const known = knownError(e);
    if (!known) throw e;
    return known;
  }
  for (const t of tasks) setImmediate(t);
  return res;
}
