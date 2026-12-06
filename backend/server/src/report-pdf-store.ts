import { and, eq, reportSnapshots, shareLinks, withFirm } from '@ledgerlens/db';
import { logger } from './logger';
import { buildReportPdf } from './report-pdf';
import { linkPayload } from './share-links';
import { putObject } from './storage';

/**
 * Builds a report PDF from the same payload as the share page and stores it (§8.3).
 * Snapshot → stored once on the snapshot (frozen). Live → the current state; the key carries the build time.
 * Used by the worker job AND directly by the web routes, so a PDF never waits on a stopped worker.
 */
export async function buildAndStoreReportPdf(firmId: string, p: { linkId?: string; snapshotId?: string }): Promise<{ key: string; pdf: Buffer } | null> {
  const res = await withFirm(firmId, async (tx) => {
    if (p.linkId) {
      const [l] = await tx.select().from(shareLinks).where(and(eq(shareLinks.firmId, firmId), eq(shareLinks.id, p.linkId)));
      if (!l) return null;
      const lp = await linkPayload(tx, l);
      return { ...lp, linkId: l.id, snapshotId: l.snapshotId };
    }
    const [s] = await tx.select().from(reportSnapshots).where(and(eq(reportSnapshots.firmId, firmId), eq(reportSnapshots.id, p.snapshotId!)));
    if (!s) return null;
    return { payload: s.payload as never, mode: 'snapshot' as const, version: s.version, generatedAt: s.createdAt, linkId: null as string | null, snapshotId: s.id as string | null };
  });
  if (!res) return null;
  const pdf = await buildReportPdf(res.payload, { mode: res.mode, version: res.version, generatedAt: res.generatedAt, link: null });
  const safe = res.payload.client.name.replace(/[^\w]+/g, '-').slice(0, 40);
  const key = `${firmId}/reports/${res.mode === 'snapshot' ? `snapshot-${res.snapshotId}` : `live-${res.linkId}/${Date.now()}`}/${safe}-${res.payload.period.from}-${res.payload.period.to}.pdf`;
  await putObject(key, pdf, 'application/pdf');
  await withFirm(firmId, async (tx) => {
    if (res.mode === 'snapshot' && res.snapshotId) await tx.update(reportSnapshots).set({ pdfKey: key }).where(eq(reportSnapshots.id, res.snapshotId));
    if (res.linkId) await tx.update(shareLinks).set({ pdfKey: key }).where(eq(shareLinks.id, res.linkId));
  });
  logger.info({ firmId, key, bytes: pdf.length, mode: res.mode }, 'report pdf built');
  return { key, pdf };
}

/** Name for the downloaded file. */
export const pdfFileName = (key: string) => key.split('/').pop() ?? 'report.pdf';
