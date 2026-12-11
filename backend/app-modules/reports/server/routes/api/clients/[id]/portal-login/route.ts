import { and, clients, eq } from '@ledgerlens/db';
import { apiFirm, HttpError, route } from '../../../../../../../shared/server/context';
import { getPortalLogin, portalLoginSchema, setPortalLogin } from '../../../../../portal-login';

type Ctx = { params: Promise<{ id: string }> };

/** Clients → Settings: the username and password this client opens their report link with. */
export const GET = route(async (_req: Request, { params }: Ctx) => {
  const { id } = await params;
  const c = await apiFirm('manage_clients');
  const login = await c.db(async (tx) => {
    const [cl] = await tx.select({ id: clients.id }).from(clients).where(and(eq(clients.firmId, c.firmId), eq(clients.id, id)));
    if (!cl) throw new HttpError(404, 'client not found');
    return getPortalLogin(tx, c.firmId, id);
  });
  return Response.json({ login }, { headers: { 'Cache-Control': 'private, no-store' } });
});

export const PUT = route(async (req: Request, { params }: Ctx) => {
  const { id } = await params;
  const c = await apiFirm('manage_clients');
  const b = portalLoginSchema.parse(await req.json());
  await c.db((tx) => setPortalLogin(tx, c.firmId, c.user.id, id, b));
  return Response.json({ ok: true });
});
