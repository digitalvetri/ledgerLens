'use client';
import * as React from 'react';
import { Maximize2, Minimize2 } from 'lucide-react';
import { Button, Card, cn, PageHeader } from '@ledgerlens/ui';
import { useFresh } from './fresh';

/**
 * User login · Reports: Profit & Loss, Balance Sheet, GST, bank and bills of their books, with PDF / Excel downloads —
 * the same report a firm's client gets on their link, read-only, in a sandboxed frame.
 */
export function OwnerReports() {
  const [full, setFull] = React.useState(false);
  const frame = React.useRef<HTMLIFrameElement>(null);
  // The report tells which page and period is open, so it opens there again with the new figures.
  const at = React.useRef('');
  const [src, setSrc] = React.useState('/api/my/report');
  React.useEffect(() => {
    const told = (e: MessageEvent) => {
      const v = (e.data as { reportAt?: unknown } | null)?.reportAt;
      if (e.source === frame.current?.contentWindow && typeof v === 'string') at.current = v.slice(0, 200);
    };
    window.addEventListener('message', told);
    return () => window.removeEventListener('message', told);
  }, []);
  useFresh(() => setSrc(`/api/my/report?v=${Date.now()}#${encodeURIComponent(at.current)}`), (e) => e.type === 'books', 60_000);

  // The report fills the window; the browser goes full screen too where it can. The frame stays mounted either way, so
  // the report and period the user is on are kept.
  const open = () => {
    setFull(true);
    void document.documentElement.requestFullscreen?.().catch(() => {});
  };
  const close = () => {
    setFull(false);
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
  };
  React.useEffect(() => {
    if (!full) return;
    const left = () => { if (!document.fullscreenElement) setFull(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setFull(false); };
    document.addEventListener('fullscreenchange', left);
    document.addEventListener('keydown', key);
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('fullscreenchange', left);
      document.removeEventListener('keydown', key);
      document.body.style.overflow = '';
    };
  }, [full]);
  // Leaving the page (browser Back) leaves full screen as well.
  React.useEffect(() => () => { if (document.fullscreenElement) void document.exitFullscreen().catch(() => {}); }, []);

  return (
    <>
      <PageHeader
        title="Reports"
        meta="Profit & Loss, Balance Sheet, GST and more. Use the download buttons inside for PDF or Excel."
        actions={<Button variant="secondary" onClick={open}><Maximize2 size={16} /> Full screen</Button>}
      />
      <Card className={cn('overflow-hidden p-0', full && 'fixed inset-0 z-40 flex flex-col rounded-none border-0')}>
        {full ? (
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-line px-4 py-2">
            <span className="text-[14px] font-semibold">Reports</span>
            <Button variant="secondary" size="sm" onClick={close} autoFocus><Minimize2 size={16} /> Exit full screen</Button>
          </div>
        ) : null}
        <iframe ref={frame} src={src} title="Your reports" className={cn('w-full border-0', full ? 'min-h-0 flex-1' : 'h-[80dvh]')} sandbox="allow-scripts allow-modals allow-downloads allow-popups" />
      </Card>
    </>
  );
}
