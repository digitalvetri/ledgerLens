import { apiFirm, route } from '@/lib/context';
import { loadGroupMapping } from '@/lib/data/groups';

export const GET = route(async () => {
  const c = await apiFirm('read');
  return Response.json(await c.db((tx) => loadGroupMapping(tx, c.firmId)));
});
