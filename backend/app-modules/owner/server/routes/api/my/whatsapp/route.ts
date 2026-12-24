import { z } from 'zod';
import { route } from '../../../../../../shared/server/context';
import { apiOwner } from '../../../../owner';
import { ownerGroups, pickOwnerGroup } from '../../../../whatsapp';

/** User login: the linked number's groups, to pick the one that is read. `groups: null` = still coming, ask again. */
export const GET = route(async (req: Request) => {
  const o = await apiOwner('manage_whatsapp');
  return Response.json({ groups: await ownerGroups(o, { fresh: new URL(req.url).searchParams.has('fresh') }) });
});

export const PUT = route(async (req: Request) => {
  const o = await apiOwner('manage_whatsapp');
  const { jid } = z.object({ jid: z.string().min(5).max(100) }).parse(await req.json());
  return Response.json({ group: await pickOwnerGroup(o, jid) });
});
