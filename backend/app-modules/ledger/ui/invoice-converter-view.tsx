'use client';
import * as React from 'react';
import { saveConverted } from './save-converted';
import Link from 'next/link';
import { AlertTriangle, CheckCircle2, ChevronLeft, FileUp, FolderOpen, Loader2, Save, Trash2, XCircle } from 'lucide-react';
import { Button, Card, PageHeader } from '@ledgerlens/ui';
import { invoiceFlags, markWrongSide, type InvoiceRow, type InvoiceSide } from '@ledgerlens/core/invoice-rows';
import { parseInrToPaise } from '@ledgerlens/core/money';

type Failed = { file: string; error: string; blob?: File };
const AMOUNTS = [
  ['taxablePaise', 'Taxable'], ['cgstPaise', 'CGST'], ['sgstPaise', 'SGST'], ['igstPaise', 'IGST'], ['cessPaise', 'Cess'], ['totalPaise', 'Total'],
] as const;
type AmountKey = (typeof AMOUNTS)[number][0];
const rupees = (p: number | null) => (p == null ? '' : (p / 100).toFixed(2));
type FileState = { name: string; status: 'waiting' | 'reading' | 'done' | 'failed'; found?: number };
const READABLE = /\.(pdf|jpe?g|png|webp)$/i;
const pathOf = (f: File) => (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;

/** Every file inside dropped folders (and sub-folders), plus any loose files. */
async function droppedFiles(dt: DataTransfer): Promise<File[]> {
  const entries = [...dt.items].map((i) => i.webkitGetAsEntry?.()).filter(Boolean) as FileSystemEntry[];
  if (!entries.length) return [...dt.files];
  const out: File[] = [];
  const walk = async (e: FileSystemEntry): Promise<void> => {
    if (e.isFile) out.push(await new Promise<File>((res, rej) => (e as FileSystemFileEntry).file(res, rej)));
    else if (e.isDirectory) {
      const reader = (e as FileSystemDirectoryEntry).createReader();
      for (;;) {
        const batch = await new Promise<FileSystemEntry[]>((res, rej) => reader.readEntries(res, rej));
        if (!batch.length) break;
        for (const c of batch) await walk(c);
      }
    }
  };
  for (const e of entries) await walk(e);
  return out;
}

/**
 * Book converter → Sales / Purchase: invoice photos or PDFs → one checked row per invoice → Sales.xlsx / Purchase.xlsx
 * for Books → Import, saved in Book converter → Documents. The rows live only on this page until then.
 */
export function InvoiceConverterView({ side }: { side: InvoiceSide }) {
  const sales = side === 'sales';
  const [rows, setRows] = React.useState<InvoiceRow[]>([]);
  const [failed, setFailed] = React.useState<Failed[]>([]);
  const [progress, setProgress] = React.useState<{ done: number; total: number } | null>(null);
  const [drag, setDrag] = React.useState(false);
  const [busyDl, setBusyDl] = React.useState(false);
  const input = React.useRef<HTMLInputElement>(null);
  const folder = React.useRef<HTMLInputElement>(null);
  const [fileList, setFileList] = React.useState<FileState[]>([]);
  const [skipped, setSkipped] = React.useState(0);
  const mark = (name: string, st: Partial<FileState>) => setFileList((x) => x.map((f) => (f.name === name ? { ...f, ...st } : f)));
  const setMarked = (fn: (x: InvoiceRow[]) => InvoiceRow[]) => setRows((x) => markWrongSide(fn(x), side));

  const read = async (all: File[]) => {
    const files = all.filter((f) => READABLE.test(f.name));
    setSkipped(all.length - files.length);
    if (!files.length || progress) return;
    setFileList((x) => [...x.filter((f) => !files.some((n) => pathOf(n) === f.name)), ...files.map((f) => ({ name: pathOf(f), status: 'waiting' as const }))]);
    setFailed((x) => x.filter((f) => !files.some((n) => n === f.blob)));
    setProgress({ done: 0, total: files.length });
    for (const [i, f] of files.entries()) {
      mark(pathOf(f), { status: 'reading' });
      let ok = false;
      try {
        const fd = new FormData();
        fd.set('file', f); fd.set('side', side);
        const r = await fetch('/api/book-converter/invoices', { method: 'POST', body: fd });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) setFailed((x) => [...x, { file: f.name, error: j.error ?? 'Could not read this file.', blob: r.status === 503 ? f : undefined }]);
        else if (!j.rows?.length) setFailed((x) => [...x, { file: f.name, error: 'No invoice found in this file.' }]);
        else { ok = true; mark(pathOf(f), { status: 'done', found: j.rows.length }); setMarked((x) => [...x, ...(j.rows as InvoiceRow[])]); }
      } catch {
        setFailed((x) => [...x, { file: f.name, error: 'Network error. Try this file again.', blob: f }]);
      }
      if (!ok) mark(pathOf(f), { status: 'failed' });
      setProgress({ done: i + 1, total: files.length });
    }
    setProgress(null);
  };

  const edit = (i: number, patch: Partial<InvoiceRow>) =>
    setRows((x) => x.map((r, j) => {
      if (j !== i) return r;
      const n = { ...r, ...patch };
      const keep = r.flags.filter((f) => f.startsWith('Credit/debit note') || f.startsWith('Wrong page?'));
      return { ...n, flags: [...keep, ...invoiceFlags(n, side)] };
    }));
  const editAmount = (i: number, k: AmountKey, v: string) => {
    const p = parseInrToPaise(v);
    const nullable = k === 'taxablePaise' || k === 'totalPaise';
    edit(i, { [k]: p ?? (nullable ? null : 0) } as Partial<InvoiceRow>);
  };

  const flagged = rows.filter((r) => r.flags.length).length;
  const [saved, setSaved] = React.useState<{ ok: boolean; text: string } | null>(null);
  const save = async () => {
    setBusyDl(true); setSaved(null);
    try {
      const r = await fetch('/api/book-converter/invoices/xlsx', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ side, rows: rows.map(({ flags: _f, ...r }) => r) }),
      });
      if (!r.ok) throw new Error('The file could not be made. Try again.');
      const name = sales ? 'Sales.xlsx' : 'Purchase.xlsx';
      await saveConverted(sales ? 'book-sales' : 'book-purchase', [{ name, blob: await r.blob() }]);
      setSaved({ ok: true, text: `${name} is saved.` });
    } catch (e) { setSaved({ ok: false, text: (e as Error).message }); } finally { setBusyDl(false); }
  };

  const cell = 'w-full rounded border border-transparent bg-transparent px-1.5 py-1 text-[12.5px] text-text hover:border-line focus:border-gold focus:outline-none';
  const sum = (k: AmountKey) => rows.reduce((t, r) => t + (r[k] ?? 0), 0);

  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-5">
      <div className="flex flex-col gap-2">
        <Link href="/book-converter" className="inline-flex w-fit items-center gap-1 text-[13px] text-text-3 hover:text-text">
          <ChevronLeft size={14} /> Book converter
        </Link>
        <PageHeader
          title={sales ? 'Sales invoices' : 'Purchase bills'}
          meta={`${sales ? 'Sales invoice' : 'Purchase bill'} photos or PDFs → ${sales ? 'Sales' : 'Purchase'}.xlsx for Books → Import → ${sales ? 'Sales' : 'Purchase'} register. The file is saved in Documents.`}
        />
      </div>

      <Card className="p-5">
        <div
          role="button" tabIndex={0}
          onClick={() => input.current?.click()}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') input.current?.click(); }}
          onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => { e.preventDefault(); setDrag(false); void droppedFiles(e.dataTransfer).then(read); }}
          className={`flex cursor-pointer flex-col items-center gap-2 rounded-lg border-2 border-dashed px-4 py-8 text-center text-[13px] ${drag ? 'border-accent bg-surface-2' : 'border-line text-text-3'}`}
        >
          {progress ? <Loader2 size={22} className="animate-spin" /> : <FileUp size={22} />}
          <span className="font-medium text-text">
            {progress ? `Reading ${progress.done + 1 > progress.total ? progress.total : progress.done + 1} of ${progress.total}…` : `Choose or drag ${sales ? 'sales invoices' : 'purchase bills'} or a whole folder here.`}
          </span>
          <span className="text-[12px] text-text-3">
            Photos (JPG, PNG) or PDFs · {sales ? 'invoices your client issued to customers' : 'bills your client received from suppliers'} · expense bills and credit/debit notes go in Books directly
          </span>
          <input ref={input} type="file" hidden multiple accept=".pdf,image/jpeg,image/png,image/webp"
            onChange={(e) => { void read([...(e.target.files ?? [])]); e.target.value = ''; }} />
          <input ref={folder} type="file" hidden multiple {...{ webkitdirectory: '' }}
            onChange={(e) => { void read([...(e.target.files ?? [])]); e.target.value = ''; }} />
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-3 text-[12.5px] text-text-3">
          <Button size="sm" variant="secondary" disabled={!!progress} onClick={() => folder.current?.click()}>
            <FolderOpen size={14} /> Choose folder
          </Button>
          <span>Reads every PDF and photo in the folder and its sub-folders; other files are skipped.</span>
        </div>
        {fileList.length ? (
          <div className="mt-4 flex flex-col gap-1 border-t border-line pt-3">
            <div className="mb-1 text-[12px] text-text-3">
              {fileList.length} file{fileList.length === 1 ? '' : 's'} · {fileList.filter((f) => f.status === 'done').length} read
              {skipped ? ` · ${skipped} other file${skipped === 1 ? '' : 's'} skipped` : ''}
            </div>
            <div className="grid max-h-56 grid-cols-1 gap-x-6 gap-y-1 overflow-y-auto sm:grid-cols-2">
              {fileList.map((f) => (
                <div key={f.name} className="flex items-center gap-2 text-[12.5px]">
                  {f.status === 'done' ? <CheckCircle2 size={13} className="shrink-0 text-success" />
                    : f.status === 'failed' ? <XCircle size={13} className="shrink-0 text-danger" />
                    : f.status === 'reading' ? <Loader2 size={13} className="shrink-0 animate-spin text-gold" />
                    : <span className="h-[13px] w-[13px] shrink-0 rounded-full border border-line" />}
                  <span className="truncate text-text-2" title={f.name}>{f.name}</span>
                  {f.found && f.found > 1 ? <span className="shrink-0 text-text-3">{f.found} invoices</span> : null}
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </Card>

      {failed.length ? (
        <Card className="flex flex-col gap-1 border-danger/40 p-4 text-[13px]">
          {failed.map((f, i) => <div key={i} className="text-text-2"><span className="font-medium text-text">{f.file}</span>: {f.error}</div>)}
          {failed.some((f) => f.blob) ? (
            <div className="mt-2">
              <Button size="sm" variant="secondary" disabled={!!progress} onClick={() => void read(failed.flatMap((f) => (f.blob ? [f.blob] : [])))}>
                Try failed files again
              </Button>
            </div>
          ) : null}
        </Card>
      ) : null}

      {rows.length ? (
        <Card className="flex flex-col gap-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="text-[13px] text-text-2">
              {rows.length} {sales ? 'invoice' : 'bill'}{rows.length === 1 ? '' : 's'} ·{' '}
              {flagged ? <span className="text-warning">{flagged} to check</span> : <span className="text-success">all add up</span>}
              {' '}· Total ₹{rupees(sum('totalPaise'))}
            </div>
            <Button size="sm" onClick={() => void save()} disabled={busyDl || !!progress}>
              <Save size={14} /> {flagged ? `Save ${sales ? 'Sales' : 'Purchase'}.xlsx anyway` : `Save ${sales ? 'Sales' : 'Purchase'}.xlsx`}
            </Button>
          </div>
          {saved ? <div className={`text-[13px] ${saved.ok ? 'text-success' : 'text-danger'}`}>{saved.text} {saved.ok ? <Link href="/book-converter/documents" className="font-medium underline">Open Documents</Link> : null}</div> : null}
          <p className="text-[12px] text-text-3">Click any cell to fix it. Rows marked ⚠ won&apos;t import cleanly until fixed (Import needs Taxable + GST = Total).</p>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[1100px] border-collapse text-left">
              <thead>
                <tr className="border-b border-line text-[11px] uppercase tracking-wide text-text-3">
                  <th className="w-6 px-1 py-2" />
                  <th className="w-[100px] px-1 py-2">Date</th>
                  <th className="w-[110px] px-1 py-2">{sales ? 'Invoice no' : 'Bill no'}</th>
                  <th className="px-1 py-2">{sales ? 'Customer' : 'Supplier'}</th>
                  <th className="w-[150px] px-1 py-2">GSTIN</th>
                  {AMOUNTS.map(([k, l]) => <th key={k} className="w-[90px] px-1 py-2 text-right">{l}</th>)}
                  <th className="w-8 px-1 py-2" />
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <React.Fragment key={i}>
                    <tr className="border-b border-line/60 align-middle">
                      <td className="px-1" title={r.flags.join('\n') || 'Adds up'}>
                        {r.flags.length ? <AlertTriangle size={14} className="text-warning" /> : <CheckCircle2 size={14} className="text-success" />}
                      </td>
                      <td><input className={cell} value={r.date} placeholder="DD/MM/YYYY" onChange={(e) => edit(i, { date: e.target.value })} /></td>
                      <td><input className={cell} value={r.number} onChange={(e) => edit(i, { number: e.target.value })} /></td>
                      <td><input className={cell} value={r.party} title={r.file} onChange={(e) => edit(i, { party: e.target.value })} /></td>
                      <td><input className={`${cell} font-mono`} value={r.gstin} onChange={(e) => edit(i, { gstin: e.target.value.toUpperCase() })} /></td>
                      {AMOUNTS.map(([k]) => (
                        <td key={k}>
                          <input className={`${cell} text-right tabular-nums`} defaultValue={rupees(r[k])}
                            key={`${i}-${k}-${r[k]}`} onBlur={(e) => editAmount(i, k, e.target.value)} />
                        </td>
                      ))}
                      <td className="px-1">
                        <button type="button" aria-label="Remove row" className="text-text-3 hover:text-danger" onClick={() => setMarked((x) => x.filter((_, j) => j !== i))}>
                          <Trash2 size={14} />
                        </button>
                      </td>
                    </tr>
                    {r.flags.length ? (
                      <tr className="border-b border-line/60">
                        <td />
                        <td colSpan={11} className="px-1.5 pb-2 text-[11.5px] text-warning">{r.flags.join(' · ')} <span className="text-text-3">({r.file})</span></td>
                      </tr>
                    ) : null}
                  </React.Fragment>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      ) : null}
    </div>
  );
}
