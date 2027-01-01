import { Download, FileLock2 } from 'lucide-react';
import { Card } from '@ledgerlens/ui';
import { humanBytes } from '@ledgerlens/server/db-health';
import { ExcelButton } from './excel-button';
import { istDateTime } from '../../shared/ui/format';

/** Every backup file that is kept, newest first. `files` is null when the file storage does not answer. */
export function BackupDocuments({ files, keepDays, weekly }: { files: { name: string; at: string; size: number }[] | null; keepDays: number; weekly: boolean }) {
  return (
    <section className="mt-8">
      <h2 className="text-[20px] font-semibold tracking-tight">Documents</h2>
      <p className="mb-3 mt-1 text-[13px] text-text-3">Backup files, newest first. {weekly ? 'A new one is made every Sunday, and when you press Run backup' : 'A new one is made only when you press Run backup'}; files older than {keepDays} days are then removed, the newest always stays. An Excel copy is not locked: keep it private.</p>
      <Card>
        {files?.length ? (
          <ul className="divide-y divide-line text-sm">
            {files.map((f, i) => (
              <li key={f.name} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3">
                <FileLock2 size={18} className="shrink-0 text-text-3" aria-hidden />
                <span className="min-w-0 flex-1 font-medium">Backup {istDateTime(f.at)}{i === 0 ? <span className="ml-2 text-[12px] font-normal text-ok">Newest</span> : null}</span>
                <span className="num text-text-3">{humanBytes(f.size)}</span>
                <ExcelButton name={f.name} label={istDateTime(f.at)} />
                <a href={`/api/admin/backups/${f.name}`} download aria-label={`Download backup of ${istDateTime(f.at)}`} className="inline-flex h-9 items-center gap-2 rounded-[8px] border border-line bg-surface px-3 text-[13px] font-medium text-text-2 hover:bg-surface-2"><Download size={16} aria-hidden /> Download</a>
              </li>
            ))}
          </ul>
        ) : <p className="px-5 py-6 text-sm text-text-3">{files ? 'No backup yet. Press Run backup.' : 'The file storage is not answering. Try again in a minute.'}</p>}
      </Card>
    </section>
  );
}
