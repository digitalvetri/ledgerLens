import { auditLog, type Tx } from '@ledgerlens/db';

/** Append-only audit trail (§15). Always called inside withFirm. */
export async function audit(
  tx: Tx,
  e: { firmId: string; actorUserId?: string | null; action: string; entity: string; entityId?: string | null; meta?: Record<string, unknown>; ip?: string | null },
) {
  await tx.insert(auditLog).values({
    firmId: e.firmId,
    actorUserId: e.actorUserId ?? null,
    action: e.action,
    entity: e.entity,
    entityId: e.entityId ?? null,
    meta: e.meta ?? {},
    ip: e.ip ?? null,
  });
}
