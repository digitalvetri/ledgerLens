import { route } from '../../../../../../shared/server/context';
import { apiOwner, recentSends } from '../../../../owner';

/** User login: their latest sends with a plain status; `?all=1` gives everything they ever sent. */
export const GET = route(async (req: Request) => {
  const o = await apiOwner();
  return Response.json({ items: await recentSends(o, new URL(req.url).searchParams.has('all') ? null : 20) });
});
