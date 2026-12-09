import { and, clientDocuments, eq } from '@ledgerlens/db';
import { deleteObjects, logger } from '@ledgerlens/server';
import { apiFirm, HttpError, route } from '../../../../../../../shared/server/context';
import { MAX_DOCUMENT_BYTES, storeDocument } from '../../../../../documents';

/** "Upload a better copy": the new file takes the document's place and is read again. */
export const POST = route(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const c = await apiFirm('review');
  const [d] = await c.db((tx) => tx.select().from(clientDocuments).where(and(eq(clientDocuments.firmId, c.firmId), eq(clientDocuments.id, id))));
  if (!d) throw new HttpError(404, 'not found');
  if (d.docType === 'zip_folder' && d.status !== 'cant_read') throw new HttpError(409, 'Upload a new ZIP instead');
  const f = (await req.formData()).get('file');
  if (!(f instanceof File)) throw new HttpError(400, 'Choose a file');
  if (f.size > MAX_DOCUMENT_BYTES) throw new HttpError(400, 'Larger than 100 MB');
  await storeDocument(c.db, { firmId: c.firmId, clientId: d.clientId, userId: c.user.id, file: f, replaceId: id });
  await deleteObjects([d.fileKey]).catch((e) => logger.warn({ id, err: (e as Error).message }, 'document replace: old file not removed'));
  return Response.json({ ok: true });
});
