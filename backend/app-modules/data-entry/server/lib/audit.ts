/** AuditOS writeAudit → the LedgerLens audit log (same transaction, so it commits with the change). */
import { audit } from '@ledgerlens/server';
import { currentCtx } from './prisma';
import type { Req } from './router';

export async function writeAudit(input: {
  actorUserId: string | null;
  action: string;
  entityType: string;
  entityId: string;
  before?: unknown;
  after?: unknown;
  req?: Req;
}): Promise<void> {
  const c = currentCtx();
  await audit(c.tx, {
    firmId: c.firmId,
    actorUserId: input.actorUserId,
    action: input.action,
    entity: input.entityType,
    entityId: input.entityId,
    meta: { ...(input.before === undefined ? {} : { before: input.before }), ...(input.after === undefined ? {} : { after: input.after }) },
    ip: input.req?.ip ?? null,
  });
}
