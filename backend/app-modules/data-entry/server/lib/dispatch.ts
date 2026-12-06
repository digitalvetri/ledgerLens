/**
 * One Data entry request, start to finish: build the router request from a web Request, run the AuditOS routes
 * inside the firm's database transaction, and turn any failure into the AuditOS error envelope.
 * Used by the /api/data-entry route and by the tests, so both exercise exactly the same path.
 */
import type { Tx } from '@ledgerlens/db';
import { bookkeepingRouter } from '../routes';
import { ApiError } from './http';
import type { Session } from './auth';
import { isNotFound, runWithDb } from './prisma';
import type { Req } from './router';

export const PREFIX = '/api/data-entry';

export function envelope(status: number, code: string, message: string, details?: unknown): Response {
  return Response.json({ error: { code, message, ...(details === undefined ? {} : { details }) } }, { status });
}

/** Postgres error code of a driver error, if any (unique violation, out of range …). */
function pgCode(e: unknown): string | undefined {
  const x = e as { code?: unknown; cause?: { code?: unknown } };
  const c = typeof x?.code === 'string' ? x.code : typeof x?.cause?.code === 'string' ? x.cause.code : undefined;
  return c && /^[0-9A-Z]{5}$/.test(c) ? c : undefined;
}

/** The router request for a web Request (JSON body parsed; multipart bodies are read by uploadSingle). */
export async function toReq(request: Request, session: Session, ip: string | null): Promise<Req | Response> {
  const url = new URL(request.url);
  const req: Req = {
    method: request.method,
    path: url.pathname.slice(PREFIX.length) || '/',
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

/** Runs the routes in `tx` (the caller's firm-scoped transaction). A thrown error rolls the transaction back. */
export function runRoutes(tx: Tx, req: Req): Promise<Response> {
  const s = req.session!;
  return runWithDb({ tx, firmId: s.firmId, userId: s.userId }, () => bookkeepingRouter.handle(req));
}

/** A failure as the AuditOS envelope; `null` when it is not one of ours (the caller decides). */
export function knownError(e: unknown): Response | null {
  if (e instanceof ApiError) return envelope(e.status, e.code, e.message, e.details);
  if (isNotFound(e)) return envelope(404, 'not_found', 'Not found.');
  const code = pgCode(e);
  if (code === '23505') return envelope(409, 'duplicate', 'That already exists.');
  if (code === '22003') return envelope(422, 'amount_too_large', 'An amount is too large to save. Check the figure for extra digits.');
  if (code === '22P02') return envelope(400, 'validation', 'An id or value in the request is not valid.');
  return null;
}
