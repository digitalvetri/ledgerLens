import { z } from 'zod';
import { and, clientGroups, clients, eq, exports } from '@ledgerlens/db';
import { audit, enqueue } from '@ledgerlens/server';
import { apiFirm, HttpError, route } from '../../../../../shared/server/context';
import { resolvePeriod } from '../../../../../shared/server/period';

const schema = z.object({
  scope: z.enum(['group', 'client', 'all_groups']),
  kind: z.enum(['xlsx', 'csv', 'zip']),
  period: z.string().regex(/^\d{4}-\d{2}$/),
  groupId: z.uuid().optional(),
  clientId: z.uuid().optional(),
  embedThumbnails: z.boolean().optional(),
});

/** Each request creates a new export row + file; earlier downloads stay valid (§11.1). */
export const POST = route(async (req: Request) => {
  const c = await apiFirm('export');
  const b = schema.parse(await req.json());
  if (b.scope === 'group' && !b.groupId) throw new HttpError(400, 'groupId required');
  if (b.scope === 'client' && !b.clientId) throw new HttpError(400, 'clientId required');
  if (b.scope === 'all_groups' && b.kind !== 'zip') throw new HttpError(400, 'all_groups exports are ZIP');
  const { start, end } = resolvePeriod(b.period);
  const row = await c.db(async (tx) => {
    if (b.groupId) {
      const [g] = await tx.select({ id: clientGroups.id }).from(clientGroups).where(and(eq(clientGroups.firmId, c.firmId), eq(clientGroups.id, b.groupId)));
      if (!g) throw new HttpError(404, 'group not found');
    }
    if (b.clientId) {
      const [cl] = await tx.select({ id: clients.id }).from(clients).where(and(eq(clients.firmId, c.firmId), eq(clients.id, b.clientId)));
      if (!cl) throw new HttpError(404, 'client not found');
    }
    const [e] = await tx
      .insert(exports)
      .values({ firmId: c.firmId, scope: b.scope, kind: b.kind, clientGroupId: b.groupId ?? null, clientId: b.clientId ?? null, periodStart: start, periodEnd: end, requestedBy: c.user.id, options: { embedThumbnails: !!b.embedThumbnails } })
      .returning();
    await audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: 'export.request', entity: 'export', entityId: e!.id, meta: { scope: b.scope, kind: b.kind, period: b.period } });
    return e!;
  });
  await enqueue('export', { firmId: c.firmId, exportId: row.id }, { jobId: `export-${row.id}`, attempts: 2 });
  return Response.json({ id: row.id, status: row.status }, { status: 202 });
});
