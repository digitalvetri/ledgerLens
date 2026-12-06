import { periodOf } from '@ledgerlens/core';
import { eq, exports, firms, withFirm } from '@ledgerlens/db';
import { firmKeys, logger, sendEmail } from '@ledgerlens/server';
import { emails } from '@ledgerlens/server/emails';
import { buildExport } from '../exports/build';

/** Builds the export, then (for scheduled runs) emails a sign-in-protected download link. */
export async function runExport(firmId: string, exportId: string) {
  const r = await buildExport(firmId, exportId);
  const [e] = await withFirm(firmId, (tx) =>
    tx.select({ e: exports, firmName: firms.name }).from(exports).innerJoin(firms, eq(firms.id, exports.firmId)).where(eq(exports.id, exportId)),
  );
  const to = (e?.e.options as { emailTo?: string[] } | null)?.emailTo ?? [];
  if (e && e.e.scheduleId && to.length) {
    const m = await emails.scheduledExport({
      firmName: e.firmName,
      period: periodOf(e.e.periodStart, 'Asia/Kolkata'),
      url: `${process.env.APP_URL}/api/exports/${exportId}/download`,
      files: r.fileCount,
    });
    const { sender } = await withFirm(firmId, (tx) => firmKeys(tx, firmId));
    const sent = await sendEmail({ to, ...m }, sender);
    logger.info({ firmId, exportId, to, messageId: sent.id }, 'scheduled export emailed');
  }
  return r;
}
