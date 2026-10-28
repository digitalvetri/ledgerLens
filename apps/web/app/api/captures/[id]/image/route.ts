import { and, captures, eq } from '@ledgerlens/db';
import { signedUrl } from '@ledgerlens/server';
import { apiFirm, HttpError, route } from '@/lib/context';

/** Permission check, then a fresh 5-minute signed URL (§15). Storage URLs are never exposed directly. */
export const GET = route(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const c = await apiFirm('read');
  const [row] = await c.db((tx) => tx.select({ key: captures.imageKey, orig: captures.originalKey, deleted: captures.imageDeletedAt }).from(captures).where(and(eq(captures.firmId, c.firmId), eq(captures.id, id))));
  if (!row?.key) throw new HttpError(404, 'not found');
  if (row.deleted) throw new HttpError(410, 'image deleted under the retention policy');
  const original = new URL(req.url).searchParams.get('original') === '1';
  return Response.redirect(await signedUrl(original && row.orig ? row.orig : row.key, { expiresIn: 300 }), 302);
});
