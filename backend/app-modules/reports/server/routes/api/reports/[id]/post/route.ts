import { z } from 'zod';
import { tallySummaryText } from '@ledgerlens/core';
import { and, eq, shareLinks } from '@ledgerlens/db';
import { getObject, hashShareToken, linkPayload } from '@ledgerlens/server';
import { apiFirm, HttpError, route } from '../../../../../../../shared/server/context';
import { shareUrl } from '../../../../../share';
import { sendToClientGroup } from '../../../../../../../whatsapp/server/wa-send';

const body = z.object({ token: z.string().min(20).max(100), pdf: z.boolean().default(false) });

/**
 * §8.4 "Post to group" (and "Send PDF" for snapshots). Needs the raw token (shown once at creation) — it is checked
 * against the stored hash, so only someone who just created the link can post it. Manual click, rate-limited, audited.
 */
export const POST = route(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const c = await apiFirm('share_reports');
  const b = body.parse(await req.json());
  const { link, text, pdfKey } = await c.db(async (tx) => {
    const [l] = await tx.select().from(shareLinks).where(and(eq(shareLinks.firmId, c.firmId), eq(shareLinks.id, id)));
    if (!l || l.tokenHash !== hashShareToken(b.token)) throw new HttpError(404, 'link not found');
    if (l.revokedAt) throw new HttpError(409, 'link is revoked');
    const { payload } = await linkPayload(tx, l);
    const banks = payload.banks.map((x) => x.label.split(' ')[0]).join(', ');
    return { link: l, pdfKey: l.pdfKey, text: tallySummaryText(payload.report as never, { periodLabel: payload.period.label, bankLabels: banks, link: shareUrl(b.token) }) };
  });
  if (b.pdf) {
    if (link.mode !== 'snapshot') throw new HttpError(400, 'Send PDF is for snapshot reports');
    if (!pdfKey) throw new HttpError(409, 'The PDF is still being prepared — try again in a few seconds');
    const buf = await getObject(pdfKey);
    const r = await sendToClientGroup(c, { clientId: link.clientId, text, action: 'report.post_pdf', entity: 'share_link', entityId: link.id, media: { base64: buf.toString('base64'), fileName: pdfKey.split('/').pop()!, mimetype: 'application/pdf', caption: text } });
    return Response.json({ ok: true, ...r });
  }
  const r = await sendToClientGroup(c, { clientId: link.clientId, text, action: 'report.post_link', entity: 'share_link', entityId: link.id });
  return Response.json({ ok: true, text, ...r });
});
