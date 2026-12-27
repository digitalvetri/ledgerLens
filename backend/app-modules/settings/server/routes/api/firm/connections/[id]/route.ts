import { z } from 'zod';
import { disconnectProject, refreshProject } from '../../../../../connections';
import { apiFirm, route } from '../../../../../../../shared/server/context';

type P = { params: Promise<{ id: string }> };
const schema = z.object({ key: z.string().trim().max(4000).regex(/^[\x21-\x7e]*$/, 'The key has spaces or letters that do not belong in a key').optional() });

/** Ask the project again what it offers, or replace its key. */
export const PATCH = route(async (req: Request, { params }: P) => {
  const c = await apiFirm('manage_settings');
  await refreshProject(c, z.uuid().parse((await params).id), schema.parse(await req.json()).key);
  return Response.json({ ok: true });
});

export const DELETE = route(async (_req: Request, { params }: P) => {
  const c = await apiFirm('manage_settings');
  await disconnectProject(c, z.uuid().parse((await params).id));
  return Response.json({ ok: true });
});
