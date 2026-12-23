import { z } from 'zod';
import { encryptSecret } from '@ledgerlens/core';
import { system, withFirm } from '@ledgerlens/db';
import { releaseAwaitingKey, USER_AI_KEY } from '@ledgerlens/server';
import { hint, verifyAnthropicKey } from '../../../../../../settings/server/api-keys';
import { apiSuperAdmin, platformAudit } from '../../../../admin';
import { HttpError, route } from '../../../../../../shared/server/context';

/**
 * Save the one AI key every User login shares (platform admin). Checked with the provider, stored encrypted,
 * never returned or logged. Whatever any user sent that was waiting for a key is then read.
 */
export const PUT = route(async (req: Request) => {
  const s = await apiSuperAdmin();
  const { anthropicKey } = z.object({ anthropicKey: z.string().trim().min(1).max(300) }).parse(await req.json());
  const v = await verifyAnthropicKey(anthropicKey);
  if (!v.ok) throw new HttpError(400, v.error, { field: 'anthropicKey' });
  await system.adminSetSecret(USER_AI_KEY, encryptSecret(anthropicKey, process.env.ENCRYPTION_KEY!), hint(anthropicKey));
  const users = ((await system.adminFirmOverview('2000-01')) as { firm_id: string; kind: string }[]).filter((f) => f.kind === 'user');
  let released = 0;
  for (const u of users) released += await withFirm(u.firm_id, (tx) => releaseAwaitingKey(tx, u.firm_id));
  await platformAudit({ actorUserId: s.user.id, action: 'admin.user_ai_key_update', entity: 'platform', meta: { users: users.length, released } });
  return Response.json({ ok: true, released });
});
