import { z } from 'zod';
import { and, clients, eq, type Tx } from '@ledgerlens/db';
import { audit, clientHasBooks, firmKeys, GroupSendError, sendClientLinkToGroup, sendEmail } from '@ledgerlens/server';
import { emails } from '@ledgerlens/server/emails';
import { apiFirm, HttpError, route } from '../../../../../../../shared/server/context';
import { getPortalLogin } from '../../../../../portal-login';
import { getClientLink, newClientLink, turnOffClientLink } from '../../../../../client-link';

type Ctx = { params: Promise<{ id: string }> };

async function mustClient(tx: Tx, firmId: string, id: string) {
  const [cl] = await tx.select({ id: clients.id, name: clients.name, email: clients.email }).from(clients).where(and(eq(clients.firmId, firmId), eq(clients.id, id)));
  if (!cl) throw new HttpError(404, 'client not found');
  return cl;
}

/** "Share with client": the client's link, or null if they never had one (the dialog then asks for a new one). */
export const GET = route(async (_req: Request, { params }: Ctx) => {
  const { id } = await params;
  const c = await apiFirm('share_reports');
  const { link, email, hasLogin, hasBooks } = await c.db(async (tx) => {
    const cl = await mustClient(tx, c.firmId, id);
    return { link: await getClientLink(tx, c.firmId, id), email: cl.email, hasLogin: !!(await getPortalLogin(tx, c.firmId, id)), hasBooks: await clientHasBooks(tx, c.firmId, id) };
  });
  return Response.json({ link, email, hasLogin, hasBooks });
});

const body = z.object({ action: z.enum(['new', 'off', 'email', 'whatsapp']) });

/**
 * "New link" (old one stops working), "Turn off link", or "Send email" (sends the current link and login to the
 * email saved in the client's Settings). Nothing is emailed unless "Send email" is clicked.
 */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const { id } = await params;
  const c = await apiFirm('share_reports');
  const { action } = body.parse(await req.json());
  const { link, cl, login } = await c.db(async (tx) => {
    const cl = await mustClient(tx, c.firmId, id);
    // No Books: the link would show nothing, so it is not made or sent (turning an old link off still works).
    if (action !== 'off' && !(await clientHasBooks(tx, c.firmId, id))) throw new HttpError(409, `No Books exist for ${cl.name}. Create its Books first, then share the link.`);
    const link = action === 'new' ? await newClientLink(tx, c.firmId, c.user.id, id) : action === 'off' ? await turnOffClientLink(tx, c.firmId, c.user.id, id) : await getClientLink(tx, c.firmId, id);
    return { link, cl, login: await getPortalLogin(tx, c.firmId, id) };
  });
  let emailed: string | null = null;
  let emailError: string | null = null;
  if (action === 'email') {
    if (!link?.on || !link.url) throw new HttpError(400, 'The link is turned off. Make a new link first.');
    const to = cl.email;
    if (!to) throw new HttpError(400, "Add the client's email in Clients → Settings first");
    try {
      const mail = await emails.clientReport({ firmName: c.firm.name, clientName: cl.name, url: link.url, login });
      const { sender } = await c.db((tx) => firmKeys(tx, c.firmId));
      await sendEmail({ to: [to], ...mail }, sender);
      emailed = to;
      await c.db((tx) => audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: 'share_link.emailed', entity: 'client', entityId: id, meta: { to } }));
    } catch (e) {
      emailError = `The link was not emailed: ${(e as Error).message}`;
    }
  }
  let whatsapped = false;
  if (action === 'whatsapp') {
    // "Send on WhatsApp": the link into the client's WhatsApp group, only when clicked (the password is never sent there).
    try {
      await sendClientLinkToGroup(c.firmId, id, { action: 'share_link.whatsapp', actorUserId: c.user.id });
      whatsapped = true;
    } catch (e) {
      if (e instanceof GroupSendError) throw new HttpError(e.status, e.message);
      throw e;
    }
  }
  return Response.json({ link, email: cl.email, emailed, emailError, whatsapped, hasLogin: !!login });
});
