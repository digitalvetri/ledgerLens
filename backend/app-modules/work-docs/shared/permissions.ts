/**
 * AuditOS Workstation permissions → LedgerLens roles (viewer < staff < admin < owner).
 * Used by the server (the security control) and by the screens (menu rendering only).
 *
 *   *.read                          → every member (viewer and up)
 *   *.manage / quotation.approve    → staff and up (members who can edit create, send and finalise)
 *   engagement.manage @organisation → admin and up (editing the firm's service master: "a partner's call")
 *
 * Invoice / task conversion is not part of LedgerLens Document formats, so those permissions are never granted.
 */
export type Role = 'owner' | 'admin' | 'staff' | 'viewer';
export type Scope = 'self' | 'department' | 'organisation' | string;

const RANK: Record<Role, number> = { viewer: 0, staff: 1, admin: 2, owner: 3 };

const MIN_ROLE: Record<string, Role> = {
  'workstation.doc.read': 'viewer',
  'workstation.doc.manage': 'staff',
  'workstation.quotation.read': 'viewer',
  'workstation.quotation.manage': 'staff',
  'workstation.quotation.approve': 'staff',
  'workstation.engagement.read': 'viewer',
  'workstation.engagement.manage': 'staff',
};

export function roleCan(role: Role | undefined | null, permission: string, scope: Scope = 'self'): boolean {
  if (!role || !(role in RANK)) return false;
  let min = MIN_ROLE[permission];
  if (!min) return false;
  if (permission === 'workstation.engagement.manage' && scope === 'organisation') min = 'admin';
  return RANK[role] >= RANK[min];
}
