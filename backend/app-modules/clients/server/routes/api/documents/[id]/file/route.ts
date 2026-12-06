import { and, clientDocuments, eq } from '@ledgerlens/db';
import { objectResponse } from '@ledgerlens/server';
import { apiFirm, HttpError, route } from '../../../../../../../shared/server/context';
import { INLINE_SAFE } from '../../../../../documents';

/** The original file. PDFs and photos open in the browser; anything else is downloaded, never shown inline. */
export const GET = route(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const c = await apiFirm('read');
  const [d] = await c.db((tx) => tx.select({ key: clientDocuments.fileKey, name: clientDocuments.fileName, mime: clientDocuments.mime }).from(clientDocuments).where(and(eq(clientDocuments.firmId, c.firmId), eq(clientDocuments.id, id))));
  if (!d) throw new HttpError(404, 'not found');
  const download = new URL(req.url).searchParams.get('download') === '1';
  if (!download && d.mime && INLINE_SAFE.has(d.mime)) return objectResponse(d.key, { contentType: d.mime });
  return objectResponse(d.key, { downloadName: d.name, contentType: 'application/octet-stream' });
});
