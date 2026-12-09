import { apiFirm, route } from '../../../../../shared/server/context';
import { loadGroupMapping } from '../../../groups';

export const GET = route(async () => {
  const c = await apiFirm('read');
  return Response.json(await c.db((tx) => loadGroupMapping(tx, c.firmId)));
});
