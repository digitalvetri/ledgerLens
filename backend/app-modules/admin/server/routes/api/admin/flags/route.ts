import { z } from 'zod';
import { system } from '@ledgerlens/db';
import { logger } from '@ledgerlens/server';
import { apiSuperAdmin } from '../../../../admin';
import { route } from '../../../../../../shared/server/context';

export const POST = route(async (req: Request) => {
  const s = await apiSuperAdmin();
  const b = z.object({ key: z.string().regex(/^[a-z0-9_.-]{2,60}$/), enabled: z.boolean(), description: z.string().max(200).nullable().optional() }).parse(await req.json());
  await system.adminSetFlag(b.key, b.enabled, b.description ?? null);
  logger.warn({ admin: s.user.email, flag: b }, 'feature flag changed by super-admin');
  return Response.json({ ok: true });
});
