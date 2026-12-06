import { buildAndStoreReportPdf } from '@ledgerlens/server';

/** report-pdf job (§8.3): builds and stores the PDF (shared with the web routes). */
export async function processReportPdf(firmId: string, p: { linkId?: string; snapshotId?: string }) {
  const r = await buildAndStoreReportPdf(firmId, p);
  return r ? { key: r.key, bytes: r.pdf.length } : { skipped: 'missing' };
}
