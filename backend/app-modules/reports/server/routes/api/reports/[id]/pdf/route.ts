import { and, eq, shareLinks } from '@ledgerlens/db';
import { buildAndStoreReportPdf, objectResponse, pdfFileName } from '@ledgerlens/server';
import { apiFirm, HttpError, route } from '../../../../../../../shared/server/context';

const FRESH_MS = 10 * 60_000;
const pdfResponse = (pdf: Buffer, name: string) =>
  new Response(new Uint8Array(pdf), { headers: { 'content-type': 'application/pdf', 'content-disposition': `attachment; filename="${name}"`, 'cache-control': 'private, no-store' } });

/**
 * Download the report PDF. Snapshot → the frozen PDF; live → the current state (rebuilt when older than 10 min).
 * If none is ready it is built right here, so the download never waits for the background worker.
 */
export const GET = route(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const c = await apiFirm('read');
  const [l] = await c.db((tx) => tx.select().from(shareLinks).where(and(eq(shareLinks.firmId, c.firmId), eq(shareLinks.id, id))));
  if (!l) throw new HttpError(404, 'not found');
  const builtAt = Number(l.pdfKey?.match(/live-[^/]+\/(\d+)\//)?.[1] ?? 0);
  if (l.pdfKey && (l.mode === 'snapshot' || Date.now() - builtAt < FRESH_MS)) return objectResponse(l.pdfKey, { downloadName: pdfFileName(l.pdfKey), contentType: 'application/pdf' });
  const r = await buildAndStoreReportPdf(c.firmId, { linkId: l.id });
  if (!r) throw new HttpError(404, 'not found');
  return pdfResponse(r.pdf, pdfFileName(r.key));
});

/** Kept for older clients: builds (or rebuilds a live) PDF now. */
export const POST = route(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const c = await apiFirm('share_reports');
  const [l] = await c.db((tx) => tx.select({ id: shareLinks.id, mode: shareLinks.mode, pdfKey: shareLinks.pdfKey }).from(shareLinks).where(and(eq(shareLinks.firmId, c.firmId), eq(shareLinks.id, id))));
  if (!l) throw new HttpError(404, 'not found');
  if (l.mode === 'snapshot' && l.pdfKey) return Response.json({ ready: true });
  await buildAndStoreReportPdf(c.firmId, { linkId: id });
  return Response.json({ ready: true });
});
