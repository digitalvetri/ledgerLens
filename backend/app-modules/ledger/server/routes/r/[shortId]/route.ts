import { cookies } from 'next/headers';
import { captures, eq, withFirm } from '@ledgerlens/db';
import { audit, objectResponse } from '@ledgerlens/server';
import { FIRM_COOKIE, getSession } from '../../../../../shared/server/context';
import { findTxnFirm } from '../../../links';

export const dynamic = 'force-dynamic';

/**
 * Permanent screenshot link used in Excel (§11.3). Never expires; each visit checks login + firm membership and
 * then serves the image (through the app, or a fresh 5-minute signed URL when storage is public). Unknown or other-firm ids → 404 (existence is never revealed).
 */
export async function GET(req: Request, { params }: { params: Promise<{ shortId: string }> }) {
  const { shortId } = await params;
  const url = new URL(req.url);
  const s = await getSession();
  if (!s) return Response.redirect(new URL(`/sign-in?next=${encodeURIComponent(url.pathname)}`, process.env.APP_URL ?? url.origin), 302);
  if (!/^[0-9A-Za-z]{8}$/.test(shortId)) return new Response('Not found', { status: 404 });
  const jar = await cookies();
  const hit = await findTxnFirm(s.user.id, { shortId }, jar.get(FIRM_COOKIE)?.value);
  if (!hit) return new Response('Not found', { status: 404 });
  const captureId = hit.captureId;
  if (!captureId) return new Response('Not found', { status: 404 });
  const cap = await withFirm(hit.firmId, async (tx) => {
    const [c] = await tx.select({ key: captures.imageKey, deleted: captures.imageDeletedAt }).from(captures).where(eq(captures.id, captureId));
    await audit(tx, { firmId: hit.firmId, actorUserId: s.user.id, action: 'evidence.view', entity: 'transaction', entityId: hit.id });
    return c;
  });
  if (!cap?.key || cap.deleted) return new Response('This screenshot was removed under the firm’s retention policy.', { status: 410 });
  return objectResponse(cap.key);
}
