/**
 * AuditOS limits staff to clients assigned to them. LedgerLens has no per-client assignment: every member of a
 * firm works on all of its clients (firm separation is enforced by RLS), so these checks always pass.
 */
import type { Session } from './auth';

export function seesAllClients(_session: Session): boolean {
  return true;
}
export async function assignedClientIds(_session: Session, _scope = 'self'): Promise<string[] | 'ALL'> {
  return 'ALL';
}
export async function assertClientVisible(_session: Session, _clientId: string | null): Promise<void> {}
