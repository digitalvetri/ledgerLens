/**
 * The signed-in member, as the ported AuditOS routes see it. Permissions map onto LedgerLens roles
 * (shared/server/rbac.ts): reading needs Viewer, entering data needs Staff, setting up books needs Admin.
 */
import { can as roleCan, type Action, type Role } from '../../../shared/server/rbac';
import type { Req } from './router';
import { ApiError } from './http';

export interface Session {
  userId: string;
  firmId: string;
  role: Role;
  impersonating: boolean;
  /** Which section is asking: the old Data entry (default) or Books. Companies of one never show in the other. */
  space?: BooksSpace;
}

export type BooksSpace = 'data_entry' | 'auditos';
export const spaceOf = (s: { space?: BooksSpace }): BooksSpace => s.space ?? 'data_entry';

const PERMISSION_ACTION: Record<string, Action> = {
  'tools.audit_automation.bookkeeping.access': 'read',
  'tools.audit_automation.bookkeeping.master.read': 'read',
  'tools.audit_automation.bookkeeping.voucher.read': 'read',
  'tools.audit_automation.bookkeeping.report.read': 'read',
  'tools.audit_automation.bookkeeping.audit.read': 'read',
  'tools.audit_automation.bookkeeping.master.manage': 'review',
  'tools.audit_automation.bookkeeping.voucher.manage': 'review',
  'tools.audit_automation.bookkeeping.voucher.cancel': 'review',
  'tools.audit_automation.bookkeeping.company.manage': 'manage_clients',
  'tools.audit_automation.bookkeeping.year.manage': 'manage_clients',
  'tools.audit_automation.bookkeeping.year.close': 'manage_clients',
  'tools.audit_automation.bookkeeping.settings.manage': 'manage_clients',
  'tools.audit_automation.bookkeeping.data.manage': 'manage_clients',
};

export type PermissionCode = keyof typeof PERMISSION_ACTION | (string & {});

export function can(session: Session, permission: PermissionCode, _scope: string = 'self'): boolean {
  const action = PERMISSION_ACTION[permission];
  if (!action) return false;
  // Impersonation is read-only everywhere in LedgerLens.
  if (session.impersonating && action !== 'read') return false;
  return roleCan(session.role, action);
}

export function requireSession(req: Req): Session {
  if (!req.session) throw ApiError.unauthorized();
  return req.session;
}
