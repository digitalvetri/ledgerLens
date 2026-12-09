/**
 * Client-side `can()` — for menu rendering only. Never a security control: the API is.
 * AuditOS permission codes map onto LedgerLens roles (shared/permissions.ts).
 */
import { roleCan, type Role, type Scope } from '../../../shared/permissions';

export type PermissionCode = string;

export function can(role: string | undefined, permission: PermissionCode, scope: Scope = 'self'): boolean {
  return roleCan(role as Role | undefined, permission, scope);
}
