import { and, eq, shareLinks } from '@ledgerlens/db';
import { apiFirm, HttpError, route } from '../../../../../../../shared/server/context';
import { createShareLink } from '../../../../../share';

/** "New snapshot version" / "Regenerate link": old raw tokens are never stored, so this makes a NEW link. */
export const POST = route(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const c = await apiFirm('share_reports');
  const { mode } = ((await req.json().catch(() => ({}))) ?? {}) as { mode?: 'live' | 'snapshot' };
  const r = await c.db(async (tx) => {
    const [l] = await tx.select().from(shareLinks).where(and(eq(shareLinks.firmId, c.firmId), eq(shareLinks.id, id)));
    if (!l) throw new HttpError(404, 'link not found');
    return createShareLink(tx, c.firmId, c.user.id, {
      clientId: l.clientId,
      from: l.periodFrom!,
      to: l.periodTo!,
      accountIds: l.accountIds,
      mode: mode ?? l.mode,
      pin: null,
      expiresDays: null,
      showProofs: l.showProofs,
      allowPeriodChange: l.allowPeriodChange,
      periodPreset: l.periodPreset,
    });
  });
  return Response.json({ id: r.link.id, url: r.url, token: r.token, mode: r.link.mode, version: r.version }, { status: 201 });
});
