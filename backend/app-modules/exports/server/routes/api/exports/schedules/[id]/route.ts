import { and, eq, exportSchedules, exports } from '@ledgerlens/db';
import { audit, enqueue, previousPeriod } from '@ledgerlens/server';
import { apiFirm, HttpError, route } from '../../../../../../../shared/server/context';

type Ctx = { params: Promise<{ id: string }> };

export const DELETE = route(async (_req: Request, { params }: Ctx) => {
  const { id } = await params;
  const c = await apiFirm('export');
  const r = await c.db(async (tx) => {
    const rows = await tx.update(exportSchedules).set({ active: false }).where(and(eq(exportSchedules.firmId, c.firmId), eq(exportSchedules.id, id))).returning({ id: exportSchedules.id });
    if (rows.length) await audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: 'export.schedule_disable', entity: 'export_schedule', entityId: id });
    return rows;
  });
  if (!r.length) throw new HttpError(404, 'not found');
  return Response.json({ ok: true });
});

/** "Run now": builds the schedule's export immediately (same as the scheduler would) and emails the link. */
export const POST = route(async (_req: Request, { params }: Ctx) => {
  const { id } = await params;
  const c = await apiFirm('export');
  const exp = await c.db(async (tx) => {
    const [s] = await tx.select().from(exportSchedules).where(and(eq(exportSchedules.firmId, c.firmId), eq(exportSchedules.id, id), eq(exportSchedules.active, true)));
    if (!s) throw new HttpError(404, 'not found');
    const { start, end } = previousPeriod(new Date(), s.frequency);
    const [e] = await tx
      .insert(exports)
      .values({ firmId: c.firmId, scope: 'all_groups', kind: 'zip', periodStart: start, periodEnd: end, scheduleId: s.id, requestedBy: c.user.id, options: { emailTo: s.emailTo } })
      .returning({ id: exports.id });
    await audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: 'export.schedule_run', entity: 'export_schedule', entityId: s.id, meta: { exportId: e!.id, manual: true } });
    return e!;
  });
  await enqueue('export', { firmId: c.firmId, exportId: exp.id }, { jobId: `export-${exp.id}` });
  return Response.json({ exportId: exp.id }, { status: 202 });
});
