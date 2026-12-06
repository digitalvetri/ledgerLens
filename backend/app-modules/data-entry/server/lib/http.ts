/**
 * The response envelope the Data entry screens expect (same as AuditOS lib/http):
 *   Success: 2xx  { data: T }        Error: 4xx  { error: { code, message, details? } }
 */
import type { Req, Res } from './router';

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
  static badRequest(m: string, d?: unknown) {
    return new ApiError(400, 'validation', m, d);
  }
  static unauthorized(m = 'Sign in to continue.') {
    return new ApiError(401, 'unauthenticated', m);
  }
  static forbidden(m = 'Access denied.') {
    return new ApiError(403, 'forbidden', m);
  }
  static notFound(m = 'Not found.') {
    return new ApiError(404, 'not_found', m);
  }
  static conflict(code: string, m: string, d?: unknown) {
    return new ApiError(409, code, m, d);
  }
  static unprocessable(code: string, m: string, d?: unknown) {
    return new ApiError(422, code, m, d);
  }
  static tooMany(m = 'Too many attempts. Try again shortly.') {
    return new ApiError(429, 'rate_limited', m);
  }
}

export function ok<T>(res: Res, data: T, status = 200): void {
  res.status(status).json({ data });
}

export function noContent(res: Res): void {
  res.status(204).end();
}

/** Same shape as the Express wrapper: async handler, errors go to the router's error handling. */
export function handler(fn: (req: Req, res: Res) => Promise<unknown> | unknown) {
  return (req: Req, res: Res, next: (err?: unknown) => void) => {
    Promise.resolve(fn(req, res)).then(() => next('handled'), next);
  };
}
