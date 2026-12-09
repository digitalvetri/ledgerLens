import { z } from 'zod';
import { and, clients, eq, type Tx } from '@ledgerlens/db';
import { audit, firmKeys, sendEmail } from '@ledgerlens/server';
import { emails } from '@ledgerlens/server/emails';
import { apiFirm, HttpError, route } from '../../../../../../../shared/server/context';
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
  const { link, email } = await c.db(async (tx) => {
    const cl = await mustClient(tx, c.firmId, id);
    return { link: await getClientLink(tx, c.firmId, id), email: cl.email };
  });
  return Response.json({ link, email });
});

const body = z.object({ action: z.enum(['new', 'off', 'email']) });

/**
 * "New link" (old one stops working, and the new one is emailed to the client automatically when their profile has an
 * email), "Turn off link", or "Email link" (sends the current link again).
 */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const { id } = await params;
  const c = await apiFirm('share_reports');
  const { action } = body.parse(await req.json());
  const { link, cl } = await c.db(async (tx) => {
    const cl = await mustClient(tx, c.firmId, id);
    const link = action === 'new' ? await newClientLink(tx, c.firmId, c.user.id, id) : action === 'off' ? await turnOffClientLink(tx, c.firmId, c.user.id, id) : await getClientLink(tx, c.firmId, id);
    return { link, cl };
  });
  let emailed: string | null = null;
  let emailError: string | null = null;
  if (action !== 'off' && link?.on && link.url) {
    if (!cl.email) {
      if (action === 'email') throw new HttpError(400, "Add the client's email in Clients → Settings first");
    } else {
      try {
        const mail = await emails.auth(`${c.firm.name}: your bank report`, `${c.firm.name} has shared the latest bank report for ${cl.name}. Open the link any time to see your transactions and which ones still need a bill or proof.`, link.url, 'Open report');
        const { sender } = await c.db((tx) => firmKeys(tx, c.firmId));
        await sendEmail({ to: [cl.email], ...mail }, sender);
        emailed = cl.email;
        await c.db((tx) => audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: 'share_link.emailed', entity: 'client', entityId: id, meta: { to: cl.email } }));
      } catch (e) {
        emailError = `The link was not emailed: ${(e as Error).message}`;
      }
    }
  }
  return Response.json({ link, email: cl.email, emailed, emailError });
});
