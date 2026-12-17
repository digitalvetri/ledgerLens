import { z } from 'zod';
import { and, clientGroups, clients, eq } from '@ledgerlens/db';
import { isLinkEvery, istNow, nextLinkDate, type LinkEvery } from '@ledgerlens/core';
import { audit, clientHasBooks } from '@ledgerlens/server';
import { apiFirm, HttpError, route } from '../../../../../../../shared/server/context';
import { getClientLink, newClientLink } from '../../../../../client-link';

type Ctx = { params: Promise<{ id: string }> };
const body = z
  .object({ every: z.number().int().refine(isLinkEvery, 'every week, or every 1, 2, 3 or 12 months').nullable(), day: z.number().int().min(1).max(31), month: z.number().int().min(1).max(12).nullable().optional() })
  .refine((b) => b.every !== 0 || b.day <= 7, 'pick a weekday')
  .refine((b) => b.every !== 12 || !!b.month, 'pick the month');

/** "Send automatically" in Share with client: the report link goes to the client's WhatsApp group every 1 or 3 months. */
export const GET = route(async (_req: Request, { params }: Ctx) => {
  const { id } = await params;
  const c = await apiFirm('share_reports');
  return Response.json(await c.db(async (tx) => {
    const [r] = await tx.select({ every: clients.linkWaEvery, day: clients.linkWaDay, month: clients.linkWaMonth, from: clients.linkWaFrom, lastSent: clients.linkWaLastSent, lastError: clients.linkWaLastError })
      .from(clients).where(and(eq(clients.firmId, c.firmId), eq(clients.id, id)));
    if (!r) throw new HttpError(404, 'client not found');
    const [g] = await tx.select({ id: clientGroups.id }).from(clientGroups).where(and(eq(clientGroups.firmId, c.firmId), eq(clientGroups.clientId, id))).limit(1);
    const on = isLinkEvery(r.every) && !!r.day && !!r.from;
    return { every: on ? r.every : null, day: r.day ?? 1, month: r.month, next: on ? nextLinkDate({ every: r.every as LinkEvery, day: r.day!, month: r.month, from: r.from!, lastSent: r.lastSent }) : null, lastSent: r.lastSent, lastError: r.lastError, hasGroup: !!g, hasBooks: await clientHasBooks(tx, c.firmId, id) };
  }));
});

export const PUT = route(async (req: Request, { params }: Ctx) => {
  const { id } = await params;
  const c = await apiFirm('share_reports');
  const b = body.parse(await req.json());
  const today = istNow(new Date()).date;
  await c.db(async (tx) => {
    const [before] = await tx.select({ every: clients.linkWaEvery, day: clients.linkWaDay }).from(clients).where(and(eq(clients.firmId, c.firmId), eq(clients.id, id)));
    if (!before) throw new HttpError(404, 'client not found');
    // Turned on with no link yet: make the link now, as Share with client does.
    if (b.every !== null && !(await getClientLink(tx, c.firmId, id))) await newClientLink(tx, c.firmId, c.user.id, id);
    await tx.update(clients).set(b.every !== null ? { linkWaEvery: b.every, linkWaDay: b.day, linkWaMonth: b.every === 12 ? b.month! : null, linkWaFrom: today, linkWaLastSent: null, linkWaLastError: null } : { linkWaEvery: null })
      .where(and(eq(clients.firmId, c.firmId), eq(clients.id, id)));
    await audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: 'share_link.whatsapp_schedule', entity: 'client', entityId: id, meta: { before, after: b } });
  });
  return Response.json({ ok: true, next: b.every !== null ? nextLinkDate({ every: b.every as LinkEvery, day: b.day, month: b.month, from: today, lastSent: null }) : null });
});
