'use client';
/**
 * Client → Documents: drop in any number of files of any kind (PDF, photos, Excel, CSV, Word, XML, ZIP…). Each one is
 * kept and sorted into a bookkeeping input type. Three views: All documents, Needs check (read, but the type is unsure)
 * and Can't read (with the reason and what to do).
 */
import * as React from 'react';
import { STAGE_LABEL, documentStage, sheetsNotRead, statementOutstanding, type StatementLines } from '../shared/document-stage';
import { Badge, Button, Dialog, EmptyState, Input, Segmented, Select, useToast } from '@ledgerlens/ui';
import { FileText, RotateCcw, Trash2, Upload } from 'lucide-react';
import { DOC_TYPES, docTypeLabel } from '@ledgerlens/core/document-types';
import { CORRECTION_FLAGS, FLAG_META, RECHECK_FLAGS, type FlagCode } from '@ledgerlens/core/validate';
import { api } from '../../shared/ui/fetch';
import { istDateTime } from '../../shared/ui/format';
import { useLive } from '../../shared/ui/shell/live';
import { ManualBooks } from './manual-books';
import { SendMessage } from './send-message';

type Doc = {
  id: string; parentId: string | null; fileName: string; mime: string | null; bytes: number; status: string; docType: string | null;
  typeSource: string | null; confidence: number | null; reason: string | null; period: string | null; party: string | null;
  summary: string | null; createdAt: string;
  result?: { entries?: number; duplicates?: number; note?: string } | null;
  books?: { entries: number; review: number; posted: number; failed: number; missing?: number; recheck?: number; held?: number; heldFlags?: string[] | null } | null;
  statement?: { parseStatus: string; parseError: string | null; rows: number; status?: string; lines?: StatementLines | null } | null;
};
type View = 'all' | 'check' | 'cant';

const STATUS: Record<string, { label: string; tone: 'neutral' | 'ok' | 'warn' | 'bad' | 'info' }> = {
  uploaded: { label: 'Uploaded', tone: 'info' },
  reading: { label: 'Reading…', tone: 'info' },
  sorted: { label: 'Sorted', tone: 'ok' },
  needs_check: { label: 'Needs check', tone: 'warn' },
  cant_read: { label: "Can't read", tone: 'bad' },
  checked: { label: 'Checked by hand', tone: 'neutral' },
};
const MAX_BYTES = 100 * 1024 * 1024;
const size = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const monthOf = (iso: string) => new Date(new Date(iso).getTime() + 330 * 60_000).toISOString().slice(0, 7);
const monthLabel = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleString('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' });

export function ClientDocuments({ clientId, canEdit, canManage }: { clientId: string; canEdit: boolean; canManage: boolean }) {
  const toast = useToast();
  const [docs, setDocs] = React.useState<Doc[] | null>(null);
  const [view, setView] = React.useState<View>('all');
  const [type, setType] = React.useState('');
  const [month, setMonth] = React.useState('');
  const [uploading, setUploading] = React.useState<{ done: number; total: number } | null>(null);
  const [drag, setDrag] = React.useState(false);
  // Chosen, not uploaded yet: the caption window asks what they are (optional), read before the files like a WhatsApp caption.
  const [picked, setPicked] = React.useState<File[]>([]);
  const input = React.useRef<HTMLInputElement>(null);
  const folder = React.useRef<HTMLInputElement>(null);

  const load = React.useCallback(async () => {
    try {
      const r = await api<{ documents: Doc[] }>(`/api/clients/${clientId}/documents`);
      setDocs(r.documents);
    } catch (e) {
      toast({ text: (e as Error).message, tone: 'bad' });
    }
  }, [clientId, toast]);
  React.useEffect(() => void load(), [load]);
  useLive((e) => {
    if ((e.type === 'document' || e.type === 'books') && 'clientId' in e && e.clientId === clientId) void load();
  });
  // While files are being read, look again every few seconds too (in case a live event is missed).
  const busy = !!docs?.some((d) => (d.status === 'uploaded' && !d.reason) || d.status === 'reading');
  React.useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => void load(), 4000);
    return () => clearInterval(t);
  }, [busy, load]);

  function choose(list: File[]) {
    if (uploading) return toast({ text: 'Wait for the files being uploaded to finish' });
    // A folder brings its system files too (.DS_Store, Thumbs.db, desktop.ini): those are not documents.
    const files = list.filter((f) => !/^(\.|thumbs\.db$|desktop\.ini$)/i.test(f.name));
    const tooBig = files.filter((f) => f.size > MAX_BYTES);
    if (tooBig.length) toast({ text: `${tooBig.length} file${tooBig.length === 1 ? ' is' : 's are'} larger than 100 MB and cannot be uploaded: ${tooBig.map((f) => f.name).slice(0, 3).join(', ')}`, tone: 'bad' });
    setPicked(files.filter((f) => f.size <= MAX_BYTES));
  }

  async function upload(ok: { file: File; caption: string }[]) {
    setPicked([]);
    setUploading({ done: 0, total: ok.length });
    let failed = 0;
    // One file per request: large files stay under the upload limit and one bad file never stops the rest.
    for (let i = 0; i < ok.length; i++) {
      const fd = new FormData();
      fd.append('files', ok[i]!.file);
      if (ok[i]!.caption) fd.append('description', ok[i]!.caption);
      try {
        const res = await fetch(`/api/clients/${clientId}/documents`, { method: 'POST', body: fd });
        if (!res.ok) failed++;
      } catch {
        failed++;
      }
      setUploading({ done: i + 1, total: ok.length });
      if (i % 5 === 4) void load();
    }
    setUploading(null);
    if (ok.length) toast({ text: failed ? `${ok.length - failed} uploaded, ${failed} failed: try those again` : `${ok.length} file${ok.length === 1 ? '' : 's'} uploaded: sorting now`, tone: failed ? 'bad' : undefined });
    void load();
  }

  const all = docs ?? [];
  const counts = { all: all.length, check: all.filter((d) => d.status === 'needs_check').length, cant: all.filter((d) => d.status === 'cant_read').length };
  const months = [...new Set(all.map((d) => monthOf(d.createdAt)))].sort().reverse();
  const shown = all.filter(
    (d) =>
      (view === 'all' || (view === 'check' ? d.status === 'needs_check' : d.status === 'cant_read')) &&
      (!type || d.docType === type) &&
      (!month || monthOf(d.createdAt) === month),
  );
  const reading = all.filter((d) => (d.status === 'uploaded' && !d.reason) || d.status === 'reading').length;

  return (
    <div className="flex flex-col gap-4">
      {canEdit ? (
        <div className="flex flex-wrap items-center justify-end gap-3">
          <ManualBooks clientId={clientId} canManage={canManage} />
          <SendMessage clientId={clientId} sentNote="Message sent — reading now. It is kept in the Photos tab." />
        </div>
      ) : null}
      {canEdit && picked.length ? <CaptionDialog files={picked} onCancel={() => setPicked([])} onUpload={(x) => void upload(x)} /> : null}
      {canEdit ? (
        <div
          role="button"
          tabIndex={0}
          onClick={() => input.current?.click()}
          onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && input.current?.click()}
          onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => { e.preventDefault(); setDrag(false); void droppedFiles(e.dataTransfer).then(choose); }}
          className={`flex cursor-pointer flex-col items-center gap-2 rounded-[var(--radius-lg)] border-2 border-dashed px-4 py-8 text-center transition-colors ${drag ? 'border-gold bg-gold-tint' : 'border-line hover:bg-surface-2'}`}
        >
          <Upload size={22} strokeWidth={1.5} className="text-text-2" />
          <span className="text-sm font-medium">{uploading ? `Uploading ${uploading.done} of ${uploading.total}…` : 'Drop files or folders here, or click to choose'}</span>
          <span className="text-[12px] text-text-3">Any kind and any number: PDF, photos, Excel, CSV, Word, Tally XML, ZIP folders… up to 100 MB each</span>
          <input ref={input} type="file" multiple hidden onChange={(e) => { choose([...(e.target.files ?? [])]); e.target.value = ''; }} />
          <button type="button" className="text-[12px] font-medium text-gold underline-offset-2 hover:underline" onClick={(e) => { e.stopPropagation(); folder.current?.click(); }}>
            or choose a whole folder
          </button>
          <input ref={folder} type="file" multiple hidden {...{ webkitdirectory: '', directory: '' }} onChange={(e) => { choose([...(e.target.files ?? [])]); e.target.value = ''; }} />
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <Segmented
          label="Show"
          value={view}
          onChange={setView}
          options={[
            { value: 'all', label: `All documents (${counts.all})` },
            { value: 'check', label: `Needs check (${counts.check})` },
            { value: 'cant', label: `Can't read (${counts.cant})` },
          ]}
        />
        <Select aria-label="Type" className="w-56" value={type} onChange={(e) => setType(e.target.value)}>
          <option value="">All types</option>
          <option value="zip_folder">ZIP folder</option>
          {DOC_TYPES.map((t) => <option key={t.code} value={t.code}>{t.label}</option>)}
        </Select>
        <Select aria-label="Month uploaded" className="w-40" value={month} onChange={(e) => setMonth(e.target.value)}>
          <option value="">All months</option>
          {months.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
        </Select>
        {reading ? <span className="ml-auto text-[12px] text-text-3">Sorting {reading} file{reading === 1 ? '' : 's'}…</span> : null}
      </div>
      {view === 'check' ? <p className="text-[12px] text-text-3">Read, but the type is not sure. Pick the right type, or mark it as checked.</p> : null}
      {view === 'cant' ? <p className="text-[12px] text-text-3">These could not be read. Each shows why: upload a better copy, set its type and try again, mark it as checked to keep it as a record, or delete it.</p> : null}

      {docs === null ? (
        <p className="text-sm text-text-3">Loading…</p>
      ) : !all.length ? (
        <EmptyState title="No documents yet" body="Upload the client's invoices, registers, statements, returns and any other files. Each one is kept here and sorted by type." />
      ) : !shown.length ? (
        <EmptyState title="Nothing here" body={view === 'cant' ? 'Every file could be read.' : view === 'check' ? 'Nothing waits for a check.' : 'No documents match these filters.'} />
      ) : (
        <div className="overflow-x-auto rounded-[var(--radius-lg)] border border-line">
          <table className="w-full min-w-[760px] table-fixed text-sm">
            <thead className="border-b border-line bg-surface-2 text-left">
              <tr>
                <th className="micro w-[34%] px-4 py-2.5 font-medium">File</th>
                <th className="micro w-[24%] px-4 py-2.5 font-medium">Type</th>
                <th className="micro w-[22%] px-4 py-2.5 font-medium">Status</th>
                <th className="micro w-[12%] px-4 py-2.5 font-medium">Uploaded</th>
                <th className="w-[8%]" aria-hidden />
              </tr>
            </thead>
            <tbody>
              {shown.map((d) => <DocRow key={d.id} d={d} canEdit={canEdit} onChange={load} />)}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** Asked after files are chosen: a caption for each, or one for all of them. Every caption may be left empty. */
function CaptionDialog({ files, onCancel, onUpload }: { files: File[]; onCancel: () => void; onUpload: (x: { file: File; caption: string }[]) => void }) {
  const [rows, setRows] = React.useState(() => files.map((file) => ({ file, caption: '' })));
  const [shared, setShared] = React.useState('');
  const many = rows.length > 1;
  const out = rows.map((r) => ({ file: r.file, caption: r.caption.trim() || (many ? shared.trim() : '') }));
  const none = out.every((r) => !r.caption);
  const count = `${rows.length} file${many ? 's' : ''}`;
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onCancel(); }} title={many ? 'Add captions?' : 'Add a caption?'}>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); onUpload(out); }}>
        <p className="text-sm text-text-2">Say what {many ? 'each file' : 'this file'} is for, as you would in WhatsApp. You can also leave it empty.</p>
        {many ? (
          <label className="flex flex-col gap-1">
            <span className="text-[12px] font-medium text-text-2">One caption for all files (optional)</span>
            <Input value={shared} maxLength={1000} placeholder="e.g. Anna Nagar site cement bills, paid from HDFC" onChange={(e) => setShared(e.target.value)} />
          </label>
        ) : null}
        <ul className="max-h-72 overflow-y-auto rounded-[var(--radius-sm)] border border-line text-[13px]">
          {rows.map((r, i) => (
            <li key={i} className="border-b border-line px-3 py-2 last:border-0">
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate">{r.file.name}</span>
                <span className="num text-text-3">{size(r.file.size)}</span>
                {many ? <button type="button" className="min-h-8 px-2 text-text-3 hover:text-bad" aria-label={`Remove ${r.file.name}`} onClick={() => setRows((x) => x.filter((_, j) => j !== i))}>✕</button> : null}
              </div>
              <Input
                aria-label={`Caption for ${r.file.name}`}
                className="mt-1.5"
                placeholder={many && shared.trim() ? `Same as all: ${shared.trim()}` : 'Caption (optional), e.g. Rent paid to Ravi 5000'}
                value={r.caption}
                maxLength={1000}
                onChange={(e) => setRows((x) => x.map((y, j) => (j === i ? { ...y, caption: e.target.value } : y)))}
              />
            </li>
          ))}
        </ul>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" className="min-h-11" onClick={onCancel}>Cancel</Button>
          <Button type="submit" variant="accent" className="min-h-11"><Upload size={15} /> {none ? `Upload ${count} without caption` : `Upload ${count}`}</Button>
        </div>
      </form>
    </Dialog>
  );
}

function DocRow({ d, canEdit, onChange }: { d: Doc; canEdit: boolean; onChange: () => Promise<void> }) {
  const toast = useToast();
  const [busy, setBusy] = React.useState<string | null>(null);
  const replace = React.useRef<HTMLInputElement>(null);
  // Put back to "uploaded" with a reason: every try failed, and it waits for a person (not in the queue).
  const stopped = d.status === 'uploaded' && !!d.reason;
  // An Excel file with sheets left out is not wholly sorted: each one is named, with what to do.
  const notRead = d.status === 'sorted' ? sheetsNotRead(d.result?.note).lines : [];
  const st = stopped ? { label: 'Not read', tone: 'bad' as const } : STATUS[d.status] ?? { label: d.status, tone: 'neutral' as const };
  const isZip = d.docType === 'zip_folder';

  async function act(what: string, fn: () => Promise<unknown>, done: string) {
    setBusy(what);
    try {
      await fn();
      toast({ text: done });
      await onChange();
    } catch (e) {
      toast({ text: (e as Error).message, tone: 'bad' });
    } finally {
      setBusy(null);
    }
  }
  const setTypeTo = (docType: string) => act('type', () => api(`/api/documents/${d.id}`, { method: 'PATCH', json: { docType } }), `Type set: ${docTypeLabel(docType)}`);
  const retry = () => act('retry', () => api(`/api/documents/${d.id}`, { method: 'PATCH', json: { action: 'retry' } }), 'Reading it again');
  const checked = () => act('checked', () => api(`/api/documents/${d.id}`, { method: 'PATCH', json: { action: 'checked' } }), 'Marked as checked');
  const upload = (f: File) =>
    act('replace', async () => {
      const fd = new FormData();
      fd.append('file', f);
      const res = await fetch(`/api/documents/${d.id}/replace`, { method: 'POST', body: fd });
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? 'Upload failed');
    }, 'New copy uploaded: reading it');

  return (
    <tr className="border-t border-line align-top">
      <td className="px-4 py-3">
        <a href={`/api/documents/${d.id}/file`} target="_blank" rel="noreferrer" className="flex items-start gap-2 hover:underline">
          <FileText size={16} strokeWidth={1.5} className="mt-0.5 shrink-0 text-text-3" />
          <span className="min-w-0 break-words">{d.fileName}</span>
        </a>
        <span className="ml-6 block text-[12px] text-text-3">
          {size(d.bytes)}
          {d.parentId ? ' · from a ZIP' : ''}
          {d.party ? ` · ${d.party}` : ''}
          {d.period ? ` · ${d.period}` : ''}
        </span>
        {d.summary ? <span className="ml-6 block text-[12px] text-text-2">{d.summary}</span> : null}
      </td>
      <td className="px-4 py-3">
        {canEdit && !isZip && d.status !== 'uploaded' && d.status !== 'reading' ? (
          <Select aria-label={`Type of ${d.fileName}`} value={d.docType ?? ''} disabled={busy === 'type'} onChange={(e) => e.target.value && void setTypeTo(e.target.value)}>
            {!d.docType ? <option value="">Pick a type…</option> : null}
            {DOC_TYPES.map((t) => <option key={t.code} value={t.code}>{t.label}</option>)}
          </Select>
        ) : (
          <span>{d.status === 'uploaded' || d.status === 'reading' ? '—' : docTypeLabel(d.docType)}</span>
        )}
        {d.typeSource === 'guess' && d.docType ? <span className="mt-1 block text-[12px] text-text-3">Guessed from the file name</span> : null}
      </td>
      <td className="px-4 py-3">
        {notRead.length ? <Badge tone="warn">Half sorted</Badge> : <Badge tone={st.tone}>{st.label}</Badge>}
        {notRead.map((l) => <span key={l} className="mt-1 block text-[12px] font-medium text-text-1">{l}</span>)}
        {d.reason && (stopped || d.status === 'needs_check' || d.status === 'cant_read') ? <span className="mt-1 block text-[12px] text-text-2">{d.reason}</span> : null}
        {d.status === 'sorted' ? <BooksLine d={d} /> : null}
        {canEdit && stopped ? <Button size="sm" variant="secondary" className="mt-2" loading={busy === 'retry'} onClick={retry}>Try again</Button> : null}
        {canEdit && d.status === 'cant_read' ? (
          <div className="mt-2 flex flex-wrap gap-1.5">
            <Button size="sm" variant="secondary" loading={busy === 'replace'} onClick={() => replace.current?.click()}>Upload better copy</Button>
            <Button size="sm" variant="secondary" loading={busy === 'retry'} onClick={retry}>Try again</Button>
            <Button size="sm" variant="ghost" loading={busy === 'checked'} onClick={checked}>Mark as checked</Button>
            <input ref={replace} type="file" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); e.target.value = ''; }} />
          </div>
        ) : null}
        {canEdit && d.status === 'needs_check' ? (
          <div className="mt-2 flex flex-wrap gap-1.5">
            <Button size="sm" variant="ghost" loading={busy === 'checked'} onClick={checked}>Mark as checked</Button>
          </div>
        ) : null}
      </td>
      <td className="num px-4 py-3 text-[12px] text-text-2">{istDateTime(d.createdAt)}</td>
      <td className="px-2 py-3 text-right">
        <div className="flex justify-end gap-0.5">
          {canEdit && d.status === 'sorted' && !isZip ? (
            <Button size="sm" variant="ghost" aria-label="Read again" title="Read again" loading={busy === 'retry'} onClick={retry}>
              <RotateCcw size={15} strokeWidth={1.5} />
            </Button>
          ) : null}
          {canEdit ? <DeleteDoc d={d} onDone={onChange} /> : null}
        </div>
      </td>
    </tr>
  );
}

function DeleteDoc({ d, onDone }: { d: Doc; onDone: () => Promise<void> }) {
  const toast = useToast();
  const [open, setOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const isZip = d.docType === 'zip_folder';
  async function remove() {
    setBusy(true);
    try {
      await api(`/api/documents/${d.id}`, { method: 'DELETE' });
      setOpen(false);
      toast({ text: 'Deleted' });
      await onDone();
    } catch (e) {
      toast({ text: (e as Error).message, tone: 'bad' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      title="Delete this document?"
      trigger={
        <Button type="button" size="sm" variant="ghost" aria-label={`Delete ${d.fileName}`} title="Delete">
          <Trash2 size={15} strokeWidth={1.5} />
        </Button>
      }
    >
      <div className="flex flex-col gap-4 text-sm text-text-2">
        <p className="break-words"><span className="font-medium text-text">{d.fileName}</span> {isZip ? 'and every file taken out of it are' : 'is'} deleted for good. This cannot be undone.</p>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
          <Button type="button" variant="danger" loading={busy} onClick={remove}>Delete</Button>
        </div>
      </div>
    </Dialog>
  );
}

/** What became of a sorted invoice document: entries made, waiting in Review, posted to Books. */
function BooksLine({ d }: { d: Doc }) {
  const b = d.books;
  const parts: string[] = [];
  if (b && b.entries) {
    parts.push(`${b.entries} ${b.entries === 1 ? 'entry' : 'entries'} in Ledger`);
    if (b.posted) parts.push(b.posted === b.entries ? 'all in Books' : `${b.posted} in Books`);
    if (b.review) parts.push(`${b.review} waiting in Review`);
    if (b.recheck) parts.push(`${b.recheck} need a clearer copy — ${d.reason && d.status === 'sorted' ? d.reason.replace(/^Send a clearer copy of — /, '') : (b.heldFlags ?? []).filter((f) => (RECHECK_FLAGS as readonly string[]).includes(f)).map((f) => FLAG_META[f as FlagCode].label).join('; ')}`);
    if (b.held) parts.push(`${b.held} held, not posted — correct: ${(b.heldFlags ?? []).filter((f) => (CORRECTION_FLAGS as readonly string[]).includes(f)).map((f) => FLAG_META[f as FlagCode].label).join('; ')}`);
    if (b.failed) parts.push(`${b.failed} not posted (see Books sync)`);
  }
  const st = d.statement;
  if (st) {
    const STEP: Record<string, string> = {
      queued: 'Bank statement: waiting to be read', extracting: 'Bank statement: being read', parsed: `Bank statement: ${st.rows} lines read${st.lines?.total ? ` — ${statementOutstanding(st.lines)}` : ''}`,
      needs_mapping: 'Bank statement: needs its columns set (Bank statements page)', needs_account: `Bank statement: ${st.parseError ?? 'pick its bank account (Bank statements page)'}`,
      needs_password: 'Bank statement: needs its password (Bank statements page)', awaiting_key: 'Bank statement: needs an AI key (Settings → API keys)',
      failed: `Bank statement could not be read${st.parseError ? `: ${st.parseError}` : ''}`,
    };
    parts.push(STEP[st.parseStatus] ?? `Bank statement: ${st.parseStatus}`);
  }
  if (d.result?.duplicates) parts.push(`${d.result.duplicates} already in Ledger (not added again)`);
  const note = sheetsNotRead(d.result?.note).rest;
  if (note) parts.push(note);
  const stage = documentStage(d);
  if (stage === 'uploaded' || stage === 'reading') return parts.length ? <span className="mt-1 block text-[12px] text-text-2">{parts.join(' · ')}</span> : null;
  return (
    <span className="mt-1 block text-[12px] text-text-2">
      <b className="font-medium text-text-1">{STAGE_LABEL[stage].label}</b>
      {parts.length ? ` · ${parts.join(' · ')}` : ''}
    </span>
  );
}

/** Every file in what was dropped: plain files, and folders read through (subfolders included). */
async function droppedFiles(dt: DataTransfer): Promise<File[]> {
  const entries = [...dt.items].map((i) => i.webkitGetAsEntry?.()).filter((x): x is FileSystemEntry => !!x);
  if (!entries.some((x) => x.isDirectory)) return [...dt.files];
  const out: File[] = [];
  const walk = async (entry: FileSystemEntry): Promise<void> => {
    if (entry.isFile) {
      out.push(await new Promise<File>((res, rej) => (entry as FileSystemFileEntry).file(res, rej)));
      return;
    }
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    // readEntries gives at most 100 at a time: read until it returns none.
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((res, rej) => reader.readEntries(res, rej));
      if (!batch.length) break;
      for (const e of batch) await walk(e);
    }
  };
  for (const e of entries) await walk(e);
  return out;
}
