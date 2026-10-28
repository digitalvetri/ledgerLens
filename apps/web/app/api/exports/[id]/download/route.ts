import { redirect } from 'next/navigation';
import { and, eq, exports } from '@ledgerlens/db';
import { audit, signedUrl } from '@ledgerlens/server';
import { getFirmContext, HttpError, route } from '@/lib/context';

/** Signed download (5 min) after a firm check. Logged-out → sign-in; other firm → 404 (Gate 5.7). */
export const GET = route(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const c = await getFirmContext();
  if ('error' in c) redirect(`/sign-in?next=${encodeURIComponent(new URL(req.url).pathname)}`);
  if (!c.can('read')) throw new HttpError(404, 'not found');
  const [e] = await c.db((tx) => tx.select().from(exports).where(and(eq(exports.firmId, c.firmId), eq(exports.id, id))));
  if (!e || e.status !== 'ready' || !e.fileKey) throw new HttpError(404, 'not found');
  await c.db((tx) => audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: 'export.download', entity: 'export', entityId: id }));
  return Response.redirect(await signedUrl(e.fileKey, { expiresIn: 300, downloadName: e.fileName ?? 'export.xlsx' }), 302);
});
