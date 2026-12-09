import { and, eq, reportSnapshots, shareLinks } from '@ledgerlens/db';
import { audit, deleteObjects, logger } from '@ledgerlens/server';
import { apiFirm, HttpError, route } from '../../../../../../shared/server/context';

/** Delete a report link for good (e.g. one made by mistake). The link stops opening and leaves the Reports list; its PDF is removed. */
export const DELETE = route(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const c = await apiFirm('share_reports');
  const pdfKey = await c.db(async (tx) => {
    const [r] = await tx.delete(shareLinks).where(and(eq(shareLinks.firmId, c.firmId), eq(shareLinks.id, id))).returning({ id: shareLinks.id, clientId: shareLinks.clientId, views: shareLinks.viewCount, pdfKey: shareLinks.pdfKey });
    if (!r) throw new HttpError(404, 'link not found');
    await audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: 'report.share_delete', entity: 'share_link', entityId: id, meta: { clientId: r.clientId, views: r.views } });
    if (!r.pdfKey) return null;
    // A snapshot's PDF is shared with the snapshot and any other link to it: keep the file while anything still points at it.
    const [snap] = await tx.select({ id: reportSnapshots.id }).from(reportSnapshots).where(eq(reportSnapshots.pdfKey, r.pdfKey)).limit(1);
    const [other] = await tx.select({ id: shareLinks.id }).from(shareLinks).where(eq(shareLinks.pdfKey, r.pdfKey)).limit(1);
    return snap || other ? null : r.pdfKey;
  });
  if (pdfKey) await deleteObjects([pdfKey]).catch((e: unknown) => logger.warn({ err: e, id }, 'report pdf delete failed'));
  return Response.json({ ok: true });
});
