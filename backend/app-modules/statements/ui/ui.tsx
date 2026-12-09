'use client';
import * as React from 'react';
import { useRouter } from 'next/navigation';
import { FileUp, MessageCircle, Upload, X } from 'lucide-react';
import { Button, Dialog, Field, Select, cn, useToast } from '@ledgerlens/ui';
import { useLive } from '../../shared/ui/shell/live';
import { api } from '../../shared/ui/fetch';
import type { MonthCell } from '@ledgerlens/core/statement-coverage';

/* ------------------------------------------------------------------ labels */

export const STATUS: Record<string, { label: string; tone: 'neutral' | 'ok' | 'warn' | 'bad' | 'info' }> = {
  queued: { label: 'Reading…', tone: 'info' },
  extracting: { label: 'Reading…', tone: 'info' },
  parsed: { label: 'Read', tone: 'ok' },
  needs_mapping: { label: 'Needs column mapping', tone: 'warn' },
  needs_account: { label: 'Which account?', tone: 'warn' },
  needs_password: { label: 'Locked PDF', tone: 'warn' },
  awaiting_key: { label: 'Waiting for API key', tone: 'warn' },
  failed: { label: 'Could not read', tone: 'bad' },
};

export const ACTION_LABEL: Record<string, string> = {
  needs_mapping: 'Map columns',
  needs_account: 'Choose account',
  needs_password: 'Enter password',
  awaiting_key: 'Waiting for API key',
  failed: 'Retry',
};

export const IGNORE_LABEL: Record<string, string> = {
  no_proof_needed: 'No proof needed',
  bank_charge: 'Bank charge',
  gst_on_charges: 'GST on charges',
  sms_charge: 'SMS charge',
  interest: 'Interest',
  own_transfer: 'Own account transfer',
  cash_deposit: 'Cash deposit',
  personal: 'Personal',
  other: 'Other',
};

export function SourceIcon({ source }: { source: string }) {
  return source === 'whatsapp' ? (
    <MessageCircle size={16} strokeWidth={1.75} className="shrink-0 text-ok" aria-label="From WhatsApp" role="img" />
  ) : (
    <Upload size={16} strokeWidth={1.75} className="shrink-0 text-text-3" aria-label="Uploaded" role="img" />
  );
}

/* ------------------------------------------------------------------ coverage */

const CELL: Record<MonthCell['state'], string> = {
  full: 'bg-ok border-transparent',
  partial: 'bg-warn border-transparent',
  none: 'bg-surface-2 border-line-strong',
  future: 'bg-transparent border-dashed border-line',
};
const CELL_WORD: Record<MonthCell['state'], string> = { full: 'statement present', partial: 'partly covered', none: 'missing', future: 'not started yet' };

/** 12 month cells (Apr–Mar). Labels show on wide cells only; every cell has a text title for screen readers. */
export function CoverageStrip({ cells, labels = true, className }: { cells: MonthCell[]; labels?: boolean; className?: string }) {
  return (
    <ol className={cn('grid grid-cols-12 gap-1', className)} aria-label="Coverage by month">
      {cells.map((c) => (
        <li key={c.key} className="flex min-w-0 flex-col items-center gap-1" title={`${c.long}: ${CELL_WORD[c.state]}`}>
          {labels ? <span className="text-[10px] leading-none text-text-3">{c.label.slice(0, 1)}<span className="hidden xl:inline">{c.label.slice(1)}</span></span> : null}
          <span className={cn('block h-3 w-full rounded-[3px] border', CELL[c.state])} />
          <span className="sr-only">{`${c.long}: ${CELL_WORD[c.state]}`}</span>
        </li>
      ))}
    </ol>
  );
}

export function CoverageLegend() {
  const item = (cls: string, text: string) => (
    <span className="inline-flex items-center gap-1.5">
      <span className={cn('inline-block size-3 rounded-[3px] border', cls)} aria-hidden />
      {text}
    </span>
  );
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-text-3">
      {item(CELL.full, 'Whole month')}
      {item(CELL.partial, 'Part of the month')}
      {item(CELL.none, 'Missing')}
    </div>
  );
}

/* ------------------------------------------------------------------ live refresh */

/** Refreshes the server data when a statement changes state (debounced, so a burst of uploads refreshes once). */
export function useStatementLive(clientId?: string) {
  const router = useRouter();
  const t = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  useLive((e) => {
    if (e.type !== 'statement' && e.type !== 'tally') return;
    if (clientId && e.clientId !== clientId) return;
    if (t.current) clearTimeout(t.current);
    t.current = setTimeout(() => router.refresh(), 400);
  });
}

/* ------------------------------------------------------------------ upload */

const ACCEPT = '.pdf,.csv,.xlsx,.png,.jpg,.jpeg,.webp';
const OK_EXT = /\.(pdf|csv|xlsx|png|jpe?g|webp)$/i;
const MAX = 20 * 1024 * 1024;
/** The proxy buffers request bodies up to 10 MB, so files go up in batches below that. */
const BATCH_BYTES = 9 * 1024 * 1024;
const mb = (n: number) => `${(n / 1024 / 1024).toFixed(n < 1024 * 1024 ? 2 : 1)} MB`;

export type AccountOption = { id: string; label: string };

/**
 * Drag & drop many statement files at once. The bank and account are detected from each file unless one is chosen.
 * With `clients` the dialog also asks which client (used from the Statements home).
 */
export function UploadDialog(p: { open: boolean; onOpenChange: (o: boolean) => void; clientId?: string; accounts?: AccountOption[]; clients?: { id: string; name: string }[] }) {
  const toast = useToast();
  const router = useRouter();
  const [files, setFiles] = React.useState<File[]>([]);
  const [clientId, setClientId] = React.useState(p.clientId ?? '');
  const [accounts, setAccounts] = React.useState<AccountOption[]>(p.accounts ?? []);
  const [account, setAccount] = React.useState('auto');
  const [drag, setDrag] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [progress, setProgress] = React.useState<string | null>(null);
  const input = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    if (p.clientId || !clientId) return;
    let live = true;
    api<{ accounts: { id: string; kind: string; bankName: string; accountMasked: string | null; nickname: string | null; archived: boolean }[] }>(`/api/bank-accounts?clientId=${clientId}`)
      .then((r) => {
        if (!live) return;
        setAccounts(r.accounts.filter((a) => a.kind === 'bank' && !a.archived).map((a) => ({ id: a.id, label: a.nickname || `${a.bankName}${a.accountMasked ? ` ${a.accountMasked.replace(/^X+/i, 'XX')}` : ''}` })));
        setAccount('auto');
      })
      .catch(() => live && setAccounts([]));
    return () => {
      live = false;
    };
  }, [clientId, p.clientId]);

  function add(list: FileList | File[]) {
    const next = [...files];
    for (const f of Array.from(list)) {
      if (!OK_EXT.test(f.name)) {
        toast({ text: `${f.name}: use a PDF, CSV, XLSX or a photo`, tone: 'bad' });
        continue;
      }
      if (f.size > MAX) {
        toast({ text: `${f.name} is larger than 20 MB`, tone: 'bad' });
        continue;
      }
      if (!next.some((x) => x.name === f.name && x.size === f.size)) next.push(f);
    }
    setFiles(next);
  }

  async function submit() {
    if (!files.length || !clientId) return;
    setBusy(true);
    const batches: File[][] = [];
    let cur: File[] = [];
    let size = 0;
    for (const f of files) {
      if (cur.length && size + f.size > BATCH_BYTES) {
        batches.push(cur);
        cur = [];
        size = 0;
      }
      cur.push(f);
      size += f.size;
    }
    if (cur.length) batches.push(cur);
    let done = 0;
    try {
      for (const b of batches) {
        setProgress(`Uploading ${done + 1}–${done + b.length} of ${files.length}…`);
        const fd = new FormData();
        fd.set('clientId', clientId);
        fd.set('bankAccountId', account);
        for (const f of b) fd.append('files', f);
        await api('/api/statements/upload', { method: 'POST', body: fd });
        done += b.length;
      }
      toast({ text: `${files.length} file${files.length > 1 ? 's' : ''} uploaded — reading now`, tone: 'ok' });
      setFiles([]);
      p.onOpenChange(false);
      if (p.clientId) router.refresh();
      else router.push(`/statements/${clientId}`);
    } catch (e) {
      toast({ text: done ? `${done} uploaded; then: ${(e as Error).message}` : (e as Error).message, tone: 'bad' });
      setFiles(files.slice(done));
      if (done) router.refresh();
    } finally {
      setBusy(false);
      setProgress(null);
    }
  }

  return (
    <Dialog
      open={p.open}
      onOpenChange={(o) => !busy && p.onOpenChange(o)}
      title="Upload statements"
      description="PDF, CSV, XLSX or photos — up to 20 MB each, many at once. We find the bank and account from each file."
      footer={
        <>
          <Button variant="ghost" onClick={() => p.onOpenChange(false)} disabled={busy}>Cancel</Button>
          <Button variant="primary" disabled={!files.length || !clientId} loading={busy} onClick={submit}>
            Upload {files.length ? `${files.length} file${files.length > 1 ? 's' : ''}` : ''}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {p.clients ? (
          <Field label="Client" htmlFor="up-client">
            <Select id="up-client" className="h-11 text-sm" value={clientId} onChange={(e) => setClientId(e.target.value)}>
              <option value="">Choose a client…</option>
              {p.clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </Field>
        ) : null}
        <Field label="Bank account" htmlFor="up-account" hint="Leave on “Detect automatically” unless the files have no account number on them.">
          <Select id="up-account" className="h-11 text-sm" value={account} onChange={(e) => setAccount(e.target.value)} disabled={!clientId}>
            <option value="auto">Detect automatically</option>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
          </Select>
        </Field>
        <div
          role="button"
          tabIndex={0}
          aria-label="Choose statement files or drop them here"
          onClick={() => input.current?.click()}
          onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), input.current?.click())}
          onDragOver={(e) => {
            e.preventDefault();
            setDrag(true);
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            add(e.dataTransfer.files);
          }}
          className={cn(
            'flex min-h-36 cursor-pointer flex-col items-center justify-center gap-2 rounded-[var(--radius)] border-2 border-dashed px-4 py-6 text-center transition-colors',
            drag ? 'border-gold bg-gold-tint' : 'border-line-strong bg-surface-2 hover:border-gold',
          )}
        >
          <FileUp size={26} strokeWidth={1.5} className="text-text-2" aria-hidden />
          <span className="text-sm font-medium text-text">Drop files here or tap to choose</span>
          <span className="text-[12px] text-text-3">Bank PDFs (even password-protected), Excel/CSV downloads, passbook photos</span>
          <input ref={input} type="file" multiple accept={ACCEPT} className="sr-only" tabIndex={-1} onChange={(e) => e.target.files && (add(e.target.files), (e.target.value = ''))} />
        </div>
        {files.length ? (
          <ul className="max-h-56 divide-y divide-line overflow-y-auto rounded-[var(--radius-sm)] border border-line">
            {files.map((f, i) => (
              <li key={`${f.name}-${f.size}`} className="flex min-h-11 items-center gap-3 px-3 text-sm">
                <span className="min-w-0 flex-1 truncate">{f.name}</span>
                <span className="num shrink-0 text-[12px] text-text-3">{mb(f.size)}</span>
                <button type="button" className="grid size-9 shrink-0 place-items-center rounded-[var(--radius-sm)] text-text-3 hover:bg-surface-2" aria-label={`Remove ${f.name}`} onClick={() => setFiles(files.filter((_, j) => j !== i))} disabled={busy}>
                  <X size={16} strokeWidth={1.5} />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {progress ? <p className="text-[13px] text-text-2" role="status">{progress}</p> : null}
      </div>
    </Dialog>
  );
}
