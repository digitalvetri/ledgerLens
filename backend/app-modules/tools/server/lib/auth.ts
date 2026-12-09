/**
 * Tools permissions on LedgerLens roles (shared/server/rbac.ts), the same `can(session, permission, scope)` shape
 * Books uses (data-entry/server/lib/auth.ts).
 *
 *   tools.access, every tool                     any member who can read (Viewer and up)
 *   tools.documents.read / manage — own files    any member who can read
 *   tools.documents.read / manage — whole firm   Admin and Owner (manage_clients)
 *
 * Using a tool uploads files and creates documents, so an impersonating platform admin (always read-only in
 * LedgerLens) may open the Tools page but not run, upload or delete.
 */
import { can as roleCan, type Action } from '../../../shared/server/rbac';
import type { Session } from '../../../data-entry/server/lib/auth';

export type { Session } from '../../../data-entry/server/lib/auth';
export { requireSession } from '../../../data-entry/server/lib/auth';

export type PermissionScope = 'self' | 'organisation';
export type PermissionCode = `tools.${string}`;

/** Permissions that only look (no file is written). */
const READ_ONLY = new Set(['tools.access', 'tools.documents.read']);

function actionFor(permission: string, scope: PermissionScope): Action | null {
  if (!permission.startsWith('tools.')) return null;
  if (permission === 'tools.documents.read' || permission === 'tools.documents.manage') return scope === 'organisation' ? 'manage_clients' : 'read';
  // tools.access and every per-tool permission (tools.pdf_to_excel, tools.merge_pdf …).
  return 'read';
}

export function can(session: Session, permission: PermissionCode | string, scope: PermissionScope | string = 'self'): boolean {
  const action = actionFor(permission, scope === 'organisation' ? 'organisation' : 'self');
  if (!action) return false;
  if (session.impersonating && !READ_ONLY.has(permission)) return false;
  return roleCan(session.role, action);
}
