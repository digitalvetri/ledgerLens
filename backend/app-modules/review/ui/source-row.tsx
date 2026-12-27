'use client';
import * as React from 'react';
import { Download, FileSpreadsheet } from 'lucide-react';
import type { SourceRow } from '@ledgerlens/core/register-row';
import { api } from '../../shared/ui/fetch';

/** An entry read from an Excel / CSV register: its row of the file, where a photo entry shows its picture. */
export function SourceRowView({ id, fileUrl, className }: { id: string; fileUrl: string; className?: string }) {
  const [got, setGot] = React.useState<{ fileName: string; rows: SourceRow[] } | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => {
    let on = true;
    api<{ fileName: string; rows: SourceRow[] }>(`/api/transactions/${id}/source-row`).then((r) => on && setGot(r), (e: Error) => on && setError(e.message));
    return () => { on = false; };
  }, [id]);
  return (
    <section aria-label="Excel row" className={`flex flex-col overflow-hidden rounded-[var(--radius)] border border-line bg-surface ${className ?? ''}`}>
      <div className="flex items-center gap-1.5 border-b border-line px-4 py-3 text-[13px] text-text-2">
        <FileSpreadsheet size={15} aria-hidden /> <span className="truncate">{got ? `From ${got.fileName}` : 'From the Excel file'}{got?.rows[0] ? ` · ${got.rows[0].sheet}` : ''}</span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-2">
        {error ? <p className="py-4 text-[13px] text-text-3">{error}</p> : null}
        {!got && !error ? <p className="py-4 text-[13px] text-text-3">Loading…</p> : null}
        {got && !got.rows.length ? <p className="py-4 text-[13px] text-text-3">This entry’s row was not found in the file. Open the file to check it.</p> : null}
        {got && got.rows.length > 1 ? <p className="py-2 text-[13px] text-text-2">{got.rows.length} rows of the file fit this entry.</p> : null}
        {got?.rows.map((r, i) => (
          <dl key={i} className="mb-4 text-[14px]">
            {r.cells.map((c, k) => (
              <div key={k} className={`grid grid-cols-[2fr_3fr] gap-3 border-b border-line px-2 py-2 ${c.check ? 'bg-warn-tint/40' : ''}`}>
                <dt className="break-words text-text-3">{c.heading}</dt>
                <dd className={`num whitespace-pre-wrap break-words ${c.check ? 'font-medium' : ''}`}>{c.value || <span className="text-text-3">{c.check ? 'blank in the file' : '—'}</span>}</dd>
              </div>
            ))}
          </dl>
        ))}
      </div>
      <a href={`${fileUrl}?download=1`} className="flex items-center gap-1.5 border-t border-line px-4 py-2 text-[13px] underline">
        <Download size={14} aria-hidden /> Download the file
      </a>
    </section>
  );
}
