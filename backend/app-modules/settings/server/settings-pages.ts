import 'server-only';
import { and, asc, auditLog, desc, eq, ilike, memberships, ne, user, waConnections } from '@ledgerlens/db';
import type { FirmContext } from '../../shared/server/context';

/** Audit log (latest 300), optionally filtered by action prefix. */
export async function loadAuditLog(c: FirmContext, action?: string) {
  return c.db((tx) =>
    tx
      .select({ id: auditLog.id, action: auditLog.action, entity: auditLog.entity, entityId: auditLog.entityId, meta: auditLog.meta, ip: auditLog.ip, at: auditLog.createdAt, by: user.name })
      .from(auditLog)
      .leftJoin(user, eq(user.id, auditLog.actorUserId))
      .where(and(eq(auditLog.firmId, c.firmId), action ? ilike(auditLog.action, `${action}%`) : undefined))
      .orderBy(desc(auditLog.createdAt))
      .limit(300),
  );
}

/** Members & invites that are not disabled, oldest first; `isMe` marks the signed-in user. */
export async function loadMembers(c: FirmContext) {
  const rows = await c.db((tx) =>
    tx
      .select({ id: memberships.id, role: memberships.role, status: memberships.status, inviteEmail: memberships.inviteEmail, name: user.name, email: user.email, userId: memberships.userId, twoFactor: user.twoFactorEnabled })
      .from(memberships)
      .leftJoin(user, eq(user.id, memberships.userId))
      .where(and(eq(memberships.firmId, c.firmId), ne(memberships.status, 'disabled')))
      .orderBy(asc(memberships.createdAt)),
  );
  return rows.map((r) => ({ ...r, isMe: r.userId === c.user.id }));
}

/** The firm's latest WhatsApp connection, or null. */
export async function loadLatestWaConnection(c: FirmContext) {
  const [w] = await c.db((tx) => tx.select().from(waConnections).where(eq(waConnections.firmId, c.firmId)).orderBy(desc(waConnections.createdAt)).limit(1));
  return w ? { id: w.id, status: w.status, phoneNumber: w.phoneNumber, lastSeenAt: w.lastSeenAt?.toISOString() ?? null, qr: w.lastQr } : null;
}
