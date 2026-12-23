'use client';
import { Card, PageHeader } from '@ledgerlens/ui';

/**
 * User login · Reports: Profit & Loss, Balance Sheet, GST, bank and bills of their books, with PDF / Excel downloads —
 * the same report a firm's client gets on their link, read-only, in a sandboxed frame.
 */
export function OwnerReports() {
  return (
    <>
      <PageHeader title="Reports" meta="Profit & Loss, Balance Sheet, GST and more. Use the download buttons inside for PDF or Excel." />
      <Card className="overflow-hidden p-0">
        <iframe src="/api/my/report" title="Your reports" className="h-[80dvh] w-full border-0" sandbox="allow-scripts allow-modals allow-downloads allow-popups" />
      </Card>
    </>
  );
}
