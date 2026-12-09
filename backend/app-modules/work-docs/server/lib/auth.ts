/**
 * The signed-in member, as the ported AuditOS Workstation routes see it (platform/auth + workstation/scope).
 * Permissions map onto LedgerLens roles (shared/permissions.ts): readers view, staff and up create and edit,
 * admins and owners edit the firm's service master. Impersonation is read-only, as everywhere in LedgerLens.
 *
 * Scope: AuditOS limits `self`-scope staff to their own clients/leads. LedgerLens has no per-client assignment —
 * every member works on all of the firm's clients, and firm separation is enforced by RLS — so the scope is
 * always 'organisation' and the scope filters are empty.
 */
import { ApiError } from '../../../data-entry/server/lib/http';
import { requireSession, type Session } from '../../../data-entry/server/lib/auth';
import { rawTx } from '../../../data-entry/server/lib/prisma';
import { and, clients, eq, isNull } from '@ledgerlens/db';
import { roleCan } from '../../shared/permissions';

export { requireSession, type Session };
export type Scope = 'self' | 'department' | 'organisation';

export function can(session: Session, permission: string, scope: string = 'self'): boolean {
  if (session.impersonating && !permission.endsWith('.read')) return false;
  return roleCan(session.role, permission, scope);
}

/** AuditOS requireWorkstation: the permission or 403; returns the caller's scope. */
export function requireWorkstation(session: Session, permission: string): Scope {
  if (!can(session, permission, 'self')) throw ApiError.forbidden('You do not have permission to do that.');
  return 'organisation';
}

/** The client must be one of this firm's (RLS) and not archived. */
export async function assertCanSeeClient(_session: Session, _scope: Scope, clientId: string): Promise<void> {
  if (!/^[0-9a-f-]{36}$/i.test(clientId)) throw ApiError.badRequest('Choose a client from the list.');
  const [row] = await rawTx()
    .select({ id: clients.id })
    .from(clients)
    .where(and(eq(clients.id, clientId), isNull(clients.archivedAt)));
  if (!row) throw ApiError.notFound('Client not found.');
}

/** LedgerLens has no leads: a document is linked to a client, or to no one. */
export async function assertCanSeeLead(_session: Session, _scope: Scope, _leadId: string): Promise<void> {
  throw ApiError.badRequest('Leads are not available here. Choose a client, or leave the party empty.');
}

export async function assignedClientIds(_session: Session, _scope: Scope): Promise<string[] | 'ALL'> {
  return 'ALL';
}
