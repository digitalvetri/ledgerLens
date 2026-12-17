import { z } from 'zod';
import { and, clients, eq } from '@ledgerlens/db';
import { audit, scheduleBooksSync } from '@ledgerlens/server';
import { apiFirm, HttpError, route } from '../../../../../../../shared/server/context';

type Ctx = { params: Promise<{ id: string }> };
const body = z.object({
  gst_registration: z.enum(['regular', 'composition', 'unregistered']).nullable(),
  issues_invoices: z.boolean(),
});

/** Clients → Settings → Business type: GST registration and whether the business gives sales invoices. */
export const GET = route(async (_req: Request, { params }: Ctx) => {
  const { id } = await params;
  const c = await apiFirm('manage_clients');
  const [row] = await c.db((tx) => tx.select({ gstin: clients.gstin, gst: clients.gstRegistration, invoices: clients.issuesInvoices }).from(clients).where(and(eq(clients.firmId, c.firmId), eq(clients.id, id))));
  if (!row) throw new HttpError(404, 'client not found');
  return Response.json({ gst_registration: row.gst, has_gstin: !!row.gstin?.trim(), issues_invoices: row.invoices !== false });
});

export const PUT = route(async (req: Request, { params }: Ctx) => {
  const { id } = await params;
  const c = await apiFirm('manage_clients');
  const b = body.parse(await req.json());
  await c.db(async (tx) => {
    const [before] = await tx.select({ gst: clients.gstRegistration, invoices: clients.issuesInvoices }).from(clients).where(and(eq(clients.firmId, c.firmId), eq(clients.id, id)));
    if (!before) throw new HttpError(404, 'client not found');
    await tx.update(clients).set({ gstRegistration: b.gst_registration, issuesInvoices: b.issues_invoices ? null : false }).where(and(eq(clients.firmId, c.firmId), eq(clients.id, id)));
    await audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: 'client.business_type', entity: 'client', entityId: id, meta: { before: { gst: before.gst, issuesInvoices: before.invoices !== false }, after: { gst: b.gst_registration, issuesInvoices: b.issues_invoices } } });
  });
  // Entries already in Books are posted again under the new rule (a person's own vouchers and closed years stay).
  await scheduleBooksSync(c.firmId, id, 'business type changed');
  return Response.json({ ok: true });
});
