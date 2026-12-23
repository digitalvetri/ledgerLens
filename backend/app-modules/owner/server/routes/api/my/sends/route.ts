import { route } from '../../../../../../shared/server/context';
import { apiOwner, recentSends } from '../../../../owner';

/** User login: their latest sends with a plain status. */
export const GET = route(async () => {
  const o = await apiOwner();
  return Response.json({ items: await recentSends(o) });
});
