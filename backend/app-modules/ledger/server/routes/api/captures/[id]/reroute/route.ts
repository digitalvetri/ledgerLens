import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { and, auditLog, bankStatements, captures, clientDocuments, eq, sql } from '@ledgerlens/db';
import { enqueue, getObject, keys, putObject, RETRY } from '@ledgerlens/server';
import { apiFirm, HttpError, route } from '../../../../../../../shared/server/context';

const body = z.object({ as: z.enum(['statement', 'bill']) });

/**
 * Review → "Other images": a person's correction always wins (§5.1).
 *   statement → filed in the statements inbox and read by statement-intake
 *   bill      → re-run through extraction, treated as a bill whatever the AI says
 */
export const POST = route(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const c = await apiFirm('review');
  const { as } = body.parse(await req.json());
  const [cap] = await c.db((tx) => tx.select().from(captures).where(and(eq(captures.firmId, c.firmId), eq(captures.id, id))));
  if (!cap) throw new HttpError(404, 'not found');
  if (!['not_payment', 'failed'].includes(cap.status)) throw new HttpError(409, `cannot change a ${cap.status} item`);
  // Already read as a document (its entries are made from there): reading it again as a bill would enter it twice.
  const [doc] = await c.db((tx) => tx.select({ id: clientDocuments.id }).from(clientDocuments).where(and(eq(clientDocuments.firmId, c.firmId), eq(clientDocuments.captureId, cap.id), sql`${clientDocuments.docType} is distinct from 'other'`)));
  if (doc) throw new HttpError(409, 'this file is already in Documents');
  if (!cap.clientId) throw new HttpError(400, 'map this group to a client first');
  const key = cap.originalKey ?? cap.imageKey;
  if (!key) throw new HttpError(410, 'file no longer available');

  if (as === 'statement') {
    const statementId = randomUUID();
    const isPdf = cap.mime === 'application/pdf';
    const fileName = cap.documentName ?? `whatsapp-${cap.id.slice(0, 8)}.${isPdf ? 'pdf' : (key.split('.').pop() ?? 'jpg')}`;
    const fileKey = keys.statement(c.firmId, statementId, fileName.replace(/[^\w.-]/g, '_'));
    await putObject(fileKey, await getObject(key), cap.mime ?? 'application/octet-stream');
    await c.db(async (tx) => {
      await tx.insert(bankStatements).values({ id: statementId, firmId: c.firmId, clientId: cap.clientId!, bankName: 'Unknown bank', fileKey, fileName, fileKind: isPdf ? 'pdf_scanned' : 'image', source: 'whatsapp', captureId: cap.id, parseStatus: 'queued', uploadedBy: c.user.id });
      await tx.update(captures).set({ status: 'statement', error: null }).where(eq(captures.id, cap.id));
      await tx.insert(auditLog).values({ firmId: c.firmId, actorUserId: c.user.id, action: 'capture.reroute', entity: 'capture', entityId: cap.id, meta: { as, statementId } });
    });
    await enqueue('statement-intake', { firmId: c.firmId, statementId }, { jobId: `stmt-${statementId}`, ...RETRY });
    return Response.json({ ok: true, statementId });
  }
  await c.db(async (tx) => {
    await tx.update(captures).set({ status: 'queued', error: null }).where(eq(captures.id, cap.id));
    await tx.insert(auditLog).values({ firmId: c.firmId, actorUserId: c.user.id, action: 'capture.reroute', entity: 'capture', entityId: cap.id, meta: { as } });
  });
  await enqueue('extract', { firmId: c.firmId, captureId: cap.id, forceType: 'bill' }, { jobId: `extract-${cap.id}-bill-${Date.now()}`, ...RETRY });
  return Response.json({ ok: true });
});
