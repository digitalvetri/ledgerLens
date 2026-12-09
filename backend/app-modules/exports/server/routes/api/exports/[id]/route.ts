import { and, eq, exports } from '@ledgerlens/db';
import { apiFirm, HttpError, route } from '../../../../../../shared/server/context';

export const GET = route(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const c = await apiFirm('read');
  const [e] = await c.db((tx) => tx.select().from(exports).where(and(eq(exports.firmId, c.firmId), eq(exports.id, id))));
  if (!e) throw new HttpError(404, 'not found');
  return Response.json({ id: e.id, status: e.status, fileName: e.fileName, fileCount: e.fileCount, done: e.progressDone, total: e.progressTotal, error: e.error });
});
