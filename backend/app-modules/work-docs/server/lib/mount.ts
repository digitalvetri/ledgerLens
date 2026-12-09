/**
 * Express-style sub-router: AuditOS mounts each router at a prefix (app.use('/api/quotations', quotationsRouter))
 * and declares routes relative to it ('/', '/:id'). `mount(router, '/quotations')` gives the same shape on the
 * one LedgerLens router (data-entry/server/lib/router.ts), so the ported route files keep their paths.
 */
import type { Router } from '../../../data-entry/server/lib/router';

type Handler = NonNullable<Parameters<Router['get']>[1]>;

export interface SubRouter {
  get(path: string, ...h: Handler[]): void;
  post(path: string, ...h: Handler[]): void;
  put(path: string, ...h: Handler[]): void;
  patch(path: string, ...h: Handler[]): void;
  delete(path: string, ...h: Handler[]): void;
}

export function mount(router: Router, prefix: string): SubRouter {
  const at = (p: string) => (p === '/' ? prefix : `${prefix}${p}`);
  return {
    get: (p, ...h) => router.get(at(p), ...h),
    post: (p, ...h) => router.post(at(p), ...h),
    put: (p, ...h) => router.put(at(p), ...h),
    patch: (p, ...h) => router.patch(at(p), ...h),
    delete: (p, ...h) => router.delete(at(p), ...h),
  };
}
