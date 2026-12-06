import { and, eq, isNull, shareLinks } from '@ledgerlens/db';
import { audit } from '@ledgerlens/server';
import { apiFirm, HttpError, route } from '../../../../../../../shared/server/context';

/** Revoke a link at any time; the public page then shows "This link is no longer active". */
export const POST = route(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const c = await apiFirm('share_reports');
  await c.db(async (tx) => {
    const r = await tx.update(shareLinks).set({ revokedAt: new Date() }).where(and(eq(shareLinks.firmId, c.firmId), eq(shareLinks.id, id), isNull(shareLinks.revokedAt))).returning({ id: shareLinks.id });
    if (!r.length) throw new HttpError(404, 'link not found or already revoked');
    await audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: 'report.share_revoke', entity: 'share_link', entityId: id, meta: {} });
  });
  return Response.json({ ok: true });
});
