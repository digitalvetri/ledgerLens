import { z } from 'zod';
import { exportSchedules } from '@ledgerlens/db';
import { audit } from '@ledgerlens/server';
import { apiFirm, route } from '../../../../../../shared/server/context';

const schema = z.object({
  frequency: z.enum(['monthly', 'weekly', 'daily']),
  dayOfMonth: z.number().int().min(1).max(28).optional(),
  weekday: z.number().int().min(0).max(6).optional(),
  emailTo: z.array(z.email()).min(1).max(10),
});

export const POST = route(async (req: Request) => {
  const c = await apiFirm('export');
  const b = schema.parse(await req.json());
  const [row] = await c.db(async (tx) => {
    const r = await tx.insert(exportSchedules).values({ firmId: c.firmId, frequency: b.frequency, dayOfMonth: b.dayOfMonth ?? 1, weekday: b.weekday ?? 1, scope: 'all_groups', emailTo: b.emailTo, createdBy: c.user.id }).returning();
    await audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: 'export.schedule_create', entity: 'export_schedule', entityId: r[0]!.id, meta: b });
    return r;
  });
  return Response.json({ id: row!.id }, { status: 201 });
});
