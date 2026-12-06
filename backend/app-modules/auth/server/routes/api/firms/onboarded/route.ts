import { eq, firms } from '@ledgerlens/db';
import { apiFirm, route } from '../../../../../../shared/server/context';

export const POST = route(async () => {
  const c = await apiFirm('manage_settings');
  await c.db((tx) => tx.update(firms).set({ onboardedAt: new Date() }).where(eq(firms.id, c.firmId)));
  return Response.json({ ok: true });
});
