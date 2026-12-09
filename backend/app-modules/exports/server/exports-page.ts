import 'server-only';
import { and, desc, eq, exportSchedules, exports, user } from '@ledgerlens/db';
import { groupActivityCounts } from '@ledgerlens/server/export-data';
import type { FirmContext } from '../../shared/server/context';

/** Exports page: per-group activity for the period, export history (≤ 50) and active schedules. */
export async function loadExportsPage(c: FirmContext, period: string) {
  const d = await c.db(async (tx) => {
    const groups = await groupActivityCounts(tx, c.firmId, period);
    const history = await tx
      .select({ e: exports, by: user.name })
      .from(exports)
      .leftJoin(user, eq(user.id, exports.requestedBy))
      .where(eq(exports.firmId, c.firmId))
      .orderBy(desc(exports.createdAt))
      .limit(50);
    const schedules = await tx.select().from(exportSchedules).where(and(eq(exportSchedules.firmId, c.firmId), eq(exportSchedules.active, true)));
    return { groups, history, schedules };
  });
  return {
    groups: d.groups,
    history: d.history.map(({ e, by }) => ({ id: e.id, scope: e.scope, kind: e.kind, status: e.status, fileName: e.fileName, fileCount: e.fileCount, period: e.periodStart.toISOString(), createdAt: e.createdAt.toISOString(), by: by ?? (e.scheduleId ? 'Schedule' : '—') })),
    schedules: d.schedules.map((s) => ({ id: s.id, frequency: s.frequency, dayOfMonth: s.dayOfMonth, weekday: s.weekday, emailTo: s.emailTo, lastRunAt: s.lastRunAt?.toISOString() ?? null })),
  };
}
