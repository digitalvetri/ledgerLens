import { z } from 'zod';
import { appDb, eq, user } from '@ledgerlens/db';
import { getSession, route, HttpError } from '../../../../../../shared/server/context';

export const POST = route(async (req: Request) => {
  const s = await getSession();
  if (!s) throw new HttpError(401, 'unauthenticated');
  const { theme } = z.object({ theme: z.enum(['light', 'dark', 'system']) }).parse(await req.json());
  await appDb().update(user).set({ theme }).where(eq(user.id, s.user.id));
  return Response.json({ ok: true });
});
