'use client';
import { UncheckedProofsCard } from '../../review/ui/unchecked-proofs';
import type { UncheckedProof } from '../../review/server/unchecked-proofs';
import * as React from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ArrowLeft, ExternalLink, KeyRound, Search, Trash2, Upload } from 'lucide-react';
import { Amount, Badge, Button, ButtonLink, Card, Dialog, EmptyState, PageHeader, Segmented, Tabs, cn, useToast } from '@ledgerlens/ui';
import { PeriodPicker } from '../../shared/ui/period-picker';
import { inr as inrFmt, istDate } from '../../shared/ui/format';
import { api } from '../../shared/ui/fetch';
import type { PeriodPreset } from '@ledgerlens/core/periods';
import type { MonthCell } from '@ledgerlens/core/statement-coverage';
import { CoverageLegend, CoverageStrip, IGNORE_LABEL, STATUS, SourceIcon, UploadDialog, useStatementLive } from './ui';
import { ChooseAccountDialog, MapColumnsDialog, PasswordDialog } from './dialogs';

export type FileRow = {
  id: string;
  fileName: string;
  source: string;
  parseStatus: string;
  parseError: string | null;
  bankAccountId: string | null;
  accountLabel: string | null;
  detectedBank: string | null;
  detectedMasked: string | null;
  from: string | null;
  to: string | null;
  rows: number;
  fileKind: string | null;
  createdAt: string;
};
export type LineRow = {
  id: string;
  postedAt: string;
  narration: string;
  refNo: string | null;
  debitPaise: number;
  creditPaise: number;
  balancePaise: number | null;
  matchState: string;
  ignoreReason: string | null;
  transactionId: string | null;
  account: string;
};
export type AccountRow = { id: string; label: string; bankName: string; last4: string | null; archived: boolean; hasPassword: boolean; cells: MonthCell[] };

type Props = {
  client: { id: string; name: string };
  accounts: AccountRow[];
  allCells: MonthCell[];
  fy: number;
  account: string | null;
  range: { from: string; to: string; preset: PeriodPreset; label: string };
  filters: { state: string; q: string; side: string };
  files: FileRow[];
  lines: LineRow[];
  truncated: boolean;
  totals: { inPaise: number; outPaise: number; missing: number; count: number };
  canAct: boolean;
  /** Entries with proof that the tally could not find in these bank statements (same period / bank). */
  notInBank: { id: string; at: string | null; party: string | null; amountPaise: number; direction: string; paidVia: string | null; proofs: ('screenshot' | 'bill' | 'text')[]; checked: boolean }[];
  /** Proof that never became an entry (unread), so the tally could not check it. */
  unchecked: UncheckedProof[];
  /** Shown inside Bookkeeping → Statements (no back link; the company name is already on the page). */
  embedded?: boolean;
};

const ACTIONABLE = new Set(['needs_mapping', 'needs_account', 'needs_password', 'awaiting_key', 'failed']);

function useWide() {
  return React.useSyncExternalStore(
    (cb) => {
      const m = window.matchMedia('(min-width: 768px)');
      m.addEventListener('change', cb);
      return () => m.removeEventListener('change', cb);
    },
    () => window.matchMedia('(min-width: 768px)').matches,
    () => true,
  );
}

export function ClientStatements(p: Props) {
  const router = useRouter();
  const path = usePathname();
  const params = useSearchParams();
  const toast = useToast();
  const [upload, setUpload] = React.useState(false);
  const [dialog, setDialog] = React.useState<{ kind: 'map' | 'account' | 'password'; file: FileRow } | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);
  useStatementLive(p.client.id);
  const unmatchedCount = p.notInBank.length + p.unchecked.length;

  const setParam = React.useCallback(
    (k: string, v: string) => {
      const sp = new URLSearchParams(params.toString());
      if (v) sp.set(k, v);
      else sp.delete(k);
      router.push(`${path}${sp.size ? `?${sp}` : ''}`, { scroll: false });
    },
    [params, path, router],
  );

  const tab = p.account ?? 'all';
  const current = p.accounts.find((a) => a.id === p.account) ?? null;
  const files = current ? p.files.filter((f) => f.bankAccountId === current.id) : p.files;
  const pending = p.files.filter((f) => ACTIONABLE.has(f.parseStatus));
  const reading = p.files.filter((f) => f.parseStatus === 'queued' || f.parseStatus === 'extracting').length;

  async function retry(f: FileRow) {
    setBusy(f.id);
    try {
      await api(`/api/statements/${f.id}/retry`, { method: 'POST' });
      toast({ text: `Reading ${f.fileName} again…` });
      router.refresh();
    } catch (e) {
      toast({ text: (e as Error).message, tone: 'bad' });
    } finally {
      setBusy(null);
    }
  }

  /** The one clear next step for a file. */
  const action = (f: FileRow, full = false) => {
    if (!p.canAct && f.parseStatus !== 'awaiting_key') return null;
    const cls = full ? 'min-h-11 w-full sm:w-auto' : 'min-h-11 md:min-h-9';
    switch (f.parseStatus) {
      case 'needs_mapping':
        return <Button size="sm" variant="secondary" className={cls} onClick={() => setDialog({ kind: 'map', file: f })}>Map columns</Button>;
      case 'needs_account':
        return <Button size="sm" variant="secondary" className={cls} onClick={() => setDialog({ kind: 'account', file: f })}>Choose account</Button>;
      case 'needs_password':
        return <Button size="sm" variant="secondary" className={cls} onClick={() => setDialog({ kind: 'password', file: f })}><KeyRound size={14} strokeWidth={1.75} /> Enter password</Button>;
      case 'awaiting_key':
        return <ButtonLink size="sm" variant="secondary" className={cls} href="/settings/api-keys">Waiting for API key</ButtonLink>;
      case 'failed':
        return <Button size="sm" variant="secondary" className={cls} loading={busy === f.id} onClick={() => retry(f)}>Retry</Button>;
      default:
        return null;
    }
  };

  const why = (f: FileRow) =>
    f.parseStatus === 'needs_mapping'
      ? 'First file in this layout — tell us which column is which, once.'
      : f.parseStatus === 'needs_account'
        ? `We could not tell which account this is${f.detectedBank || f.detectedMasked ? ` (looks like ${[f.detectedBank, f.detectedMasked].filter(Boolean).join(' ')})` : ''}.`
        : f.parseStatus === 'needs_password'
          ? (f.parseError ?? 'The PDF is password-protected. Banks often use your customer ID or date of birth.')
          : f.parseStatus === 'awaiting_key'
            ? 'This is a photo or scan — add your Anthropic API key to read it.'
            : (f.parseError ?? 'Something went wrong while reading this file.');

  const tabs = [{ value: 'all', label: 'All banks' }, ...p.accounts.map((a) => ({ value: a.id, label: `${a.label}${a.archived ? ' (archived)' : ''}` }))];

  return (
    <>
      {p.embedded ? null : (
        <Link href="/statements" className="-ml-1 mb-2 inline-flex min-h-11 items-center gap-1 px-1 text-[13px] text-text-2 hover:text-text">
          <ArrowLeft size={14} aria-hidden /> Statements
        </Link>
      )}
      <PageHeader
        title={p.embedded ? 'Statements' : p.client.name}
        meta={`${p.accounts.filter((a) => !a.archived).length} bank account${p.accounts.length === 1 ? '' : 's'} · ${p.files.length} file${p.files.length === 1 ? '' : 's'}${reading ? ` · ${reading} reading now` : ''}`}
        actions={
          p.canAct ? (
            <Button variant="accent" onClick={() => setUpload(true)}>
              <Upload size={16} strokeWidth={1.75} /> Upload statements
            </Button>
          ) : null
        }
      />

      {pending.length ? (
        <Card className="mb-4 border-warn/40">
          <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
            <h2 className="text-[15px] font-semibold">Needs action <span className="num text-text-3">({pending.length})</span></h2>
          </div>
          <ul className="divide-y divide-line">
            {pending.map((f) => (
              <li key={f.id} className="flex flex-col gap-2 px-4 py-3 md:flex-row md:items-center md:gap-4">
                <div className="flex min-w-0 flex-1 items-start gap-2">
                  <SourceIcon source={f.source} />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <a href={`/api/statements/${f.id}/file`} target="_blank" rel="noreferrer" className="truncate text-sm font-medium hover:underline">{f.fileName}</a>
                      <Badge tone={STATUS[f.parseStatus]?.tone ?? 'neutral'}>{STATUS[f.parseStatus]?.label ?? f.parseStatus}</Badge>
                    </div>
                    <p className="mt-0.5 text-[13px] text-text-2">{why(f)}</p>
                  </div>
                </div>
                <div className="shrink-0">{action(f, true)}</div>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      <Tabs value={tab} onValueChange={(v) => setParam('account', v === 'all' ? '' : v)} tabs={tabs} />

      <div className="mt-4 grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Card className="p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-[15px] font-semibold">Coverage FY {p.fy}-{String(p.fy + 1).slice(2)}</h2>
            <CoverageLegend />
          </div>
          {p.accounts.length ? (
            <CoverageStrip cells={current ? current.cells : p.allCells} />
          ) : (
            <p className="text-[13px] text-text-3">No bank account yet — upload a statement and we will set one up from it.</p>
          )}
          {current && current.hasPassword ? <p className="mt-3 text-[12px] text-text-3">PDF password saved for this account — locked statements open by themselves.</p> : null}
        </Card>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Card className="p-4"><div className="text-[13px] text-text-2">Money in</div><Amount className="mt-1 block text-[17px] font-semibold text-ok" paise={p.totals.inPaise} /></Card>
          <Card className="p-4"><div className="text-[13px] text-text-2">Money out</div><Amount className="mt-1 block text-[17px] font-semibold" paise={p.totals.outPaise} /></Card>
          <button type="button" onClick={() => setParam('state', 'missing')} className="rounded-[var(--radius)] border border-line bg-surface p-4 text-left shadow-[var(--shadow-card)] hover:bg-surface-2">
            <div className="text-[13px] text-text-2">Missing proof</div>
            <div className={cn('num mt-1 text-[17px] font-semibold', p.totals.missing ? 'text-warn' : 'text-text')}>{p.totals.missing}</div>
          </button>
          <button type="button" onClick={() => setParam('state', 'unmatched')} className="rounded-[var(--radius)] border border-line bg-surface p-4 text-left shadow-[var(--shadow-card)] hover:bg-surface-2">
            <div className="text-[13px] text-text-2">Unmatched proof</div>
            <div className={cn('num mt-1 text-[17px] font-semibold', unmatchedCount ? 'text-bad' : 'text-text')}>{unmatchedCount}</div>
          </button>
        </div>
      </div>

      <FilesCard files={files} action={action} current={current} canRemove={p.canAct} />

      <LinesCard {...p} setParam={setParam} />

      {p.filters.state === 'unmatched' ? null : (
        <>
          <NotInBankCard items={p.notInBank} />
          <UncheckedProofsCard items={p.unchecked} clientId={p.client.id} />
        </>
      )}

      {p.canAct ? <UploadDialog open={upload} onOpenChange={setUpload} clientId={p.client.id} accounts={p.accounts.filter((a) => !a.archived).map((a) => ({ id: a.id, label: a.label }))} /> : null}
      {dialog?.kind === 'map' ? <MapColumnsDialog file={dialog.file} onClose={() => setDialog(null)} /> : null}
      {dialog?.kind === 'account' ? <ChooseAccountDialog file={dialog.file} accounts={p.accounts.filter((a) => !a.archived)} onClose={() => setDialog(null)} /> : null}
      {dialog?.kind === 'password' ? <PasswordDialog file={dialog.file} accounts={p.accounts.filter((a) => !a.archived)} onClose={() => setDialog(null)} /> : null}
    </>
  );
}

/* ------------------------------------------------------------------ files */

function period(f: FileRow) {
  if (!f.from || !f.to) return '—';
  return f.from.slice(0, 10) === f.to.slice(0, 10) ? istDate(f.from) : `${istDate(f.from)} – ${istDate(f.to)}`;
}

/** Remove a statement file (e.g. uploaded twice): asks first, then deletes the file and the lines read from it. */
function RemoveFile({ f }: { f: FileRow }) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  async function remove() {
    setBusy(true);
    try {
      const r = await api<{ linesRemoved: number; entriesUnmatched: number }>(`/api/statements/${f.id}`, { method: 'DELETE' });
      toast({ text: `Removed ${f.fileName}${r.linesRemoved ? ` and its ${r.linesRemoved} bank lines` : ''}` });
      setOpen(false);
      router.refresh();
    } catch (e) {
      toast({ text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="inline-grid size-11 place-items-center rounded-[var(--radius-sm)] text-text-3 hover:bg-bad-tint hover:text-bad md:size-9" aria-label={`Remove ${f.fileName}`} title="Remove this statement">
        <Trash2 size={16} strokeWidth={1.5} />
      </button>
      <Dialog open={open} onOpenChange={setOpen} title="Remove this statement?">
        <div className="flex flex-col gap-3 text-sm">
          <p className="break-all font-medium">{f.fileName}</p>
          <ul className="list-disc space-y-1 pl-5 text-text-2">
            <li>{f.parseStatus === 'parsed' ? `The ${f.rows} bank lines read from this file are removed too.` : 'This file has not been read yet, so no bank lines are removed.'}</li>
            <li>Entries made only from this statement are deleted too, and their Books vouchers are cancelled.</li>
            <li>Entries that have their own photo or bill stay, and go back to “Not checked”.</li>
            <li>Lines that also came in another statement file stay (only this file’s own lines go).</li>
          </ul>
          <p className="text-text-3">This cannot be undone — you can upload the file again if needed.</p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" className="min-h-11" onClick={() => setOpen(false)}>Cancel</Button>
            <Button variant="danger" className="min-h-11" loading={busy} onClick={remove}><Trash2 size={15} /> Remove statement</Button>
          </div>
        </div>
      </Dialog>
    </>
  );
}

function FilesCard({ files, action, current, canRemove }: { files: FileRow[]; action: (f: FileRow) => React.ReactNode; current: AccountRow | null; canRemove: boolean }) {
  const chip = (f: FileRow) => <Badge tone={STATUS[f.parseStatus]?.tone ?? 'neutral'}>{STATUS[f.parseStatus]?.label ?? f.parseStatus}</Badge>;
  const open = (f: FileRow) => (
    <a href={`/api/statements/${f.id}/file`} target="_blank" rel="noreferrer" className="inline-grid size-11 place-items-center rounded-[var(--radius-sm)] text-text-3 hover:bg-surface-2 hover:text-text md:size-9" aria-label={`Open original ${f.fileName}`} title="Open original">
      <ExternalLink size={16} strokeWidth={1.5} />
    </a>
  );
  return (
    <Card className="mt-4">
      <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
        <h2 className="text-[15px] font-semibold">Files <span className="num text-text-3">({files.length})</span></h2>
      </div>
      {!files.length ? (
        <EmptyState
          title={current ? `No statement for ${current.label} yet` : 'No statements yet'}
          body={current ? `Ask the client to send the ${current.bankName} statement in the WhatsApp group, or upload it here.` : 'Ask the client to send their bank statements in the WhatsApp group, or upload PDFs, Excel files or photos here.'}
        />
      ) : (
        <>
          <div className="hidden md:block">
            <table className="w-full table-fixed text-sm">
              <thead className="border-b border-line bg-surface-2 text-left">
                <tr>
                  <th className="micro px-4 py-2 font-medium">File</th>
                  <th className="micro w-[18%] px-3 py-2 font-medium">Account</th>
                  <th className="micro w-[22%] px-3 py-2 font-medium">Period</th>
                  <th className="micro w-[7%] px-3 py-2 text-right font-medium">Rows</th>
                  <th className="micro w-[16%] px-3 py-2 font-medium">Status</th>
                  <th className="micro w-[200px] px-3 py-2 font-medium"><span className="sr-only">Action</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {files.map((f) => (
                  <tr key={f.id} className="align-middle">
                    <td className="px-4 py-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <SourceIcon source={f.source} />
                        <span className="truncate" title={f.fileName}>{f.fileName}</span>
                      </div>
                    </td>
                    <td className="truncate px-3 py-2 text-text-2">{f.accountLabel ?? '—'}</td>
                    <td className="num px-3 py-2 text-text-2">{period(f)}</td>
                    <td className="num px-3 py-2 text-right">{f.parseStatus === 'parsed' ? f.rows : '—'}</td>
                    <td className="px-3 py-2">{chip(f)}</td>
                    <td className="px-3 py-2">
                      <div className="flex items-center justify-end gap-1">{action(f)}{open(f)}{canRemove ? <RemoveFile f={f} /> : null}</div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="divide-y divide-line md:hidden">
            {files.map((f) => (
              <li key={f.id} className="flex flex-col gap-2 px-4 py-3">
                <div className="flex items-start gap-2">
                  <SourceIcon source={f.source} />
                  <span className="min-w-0 flex-1 break-all text-sm font-medium">{f.fileName}</span>
                  {open(f)}
                  {canRemove ? <RemoveFile f={f} /> : null}
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-text-2">
                  {chip(f)}
                  {f.accountLabel ? <span>{f.accountLabel}</span> : null}
                  <span className="num">{period(f)}</span>
                  {f.parseStatus === 'parsed' ? <span className="num">{f.rows} rows</span> : null}
                </div>
                {action(f)}
              </li>
            ))}
          </ul>
        </>
      )}
    </Card>
  );
}

/* ------------------------------------------------------------------ lines */

const STATE_BADGE: Record<string, { label: string; tone: 'ok' | 'warn' | 'neutral' }> = {
  matched: { label: 'Matched', tone: 'ok' },
  unmatched: { label: 'Missing proof', tone: 'warn' },
  ignored: { label: 'Ignored', tone: 'neutral' },
};

/** "Proof not found in this statement": the other half of the tally, next to the bank lines. */
function NotInBankCard({ items }: { items: Props['notInBank'] }) {
  return (
    <Card className="mt-4">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">
        <h2 className="text-[15px] font-semibold">Proof not found in the statement <span className="num text-text-3">({items.length})</span></h2>
        <span className="text-[13px] text-text-3">A screenshot, bill or message was sent, but no matching line is in these bank statements.</span>
      </div>
      {!items.length ? (
        <p className="px-4 py-5 text-sm text-text-3">Every proof in this period was found in the bank statement.</p>
      ) : (
        <ul className="divide-y divide-line">
          {items.map((e) => (
            <li key={e.id}>
              <Link href={`/t/${e.id}`} className="flex min-h-12 flex-col gap-1 px-4 py-2.5 text-sm hover:bg-surface-2 md:flex-row md:items-center md:gap-4">
                <span className="num w-28 shrink-0 text-text-2">{e.at ? istDate(e.at) : '—'}</span>
                <span className="num w-36 shrink-0 font-medium">{inrFmt(e.amountPaise)} <span className="text-[12px] font-normal text-text-3">{e.direction === 'inflow' ? 'in' : 'out'}</span></span>
                <span className="min-w-0 flex-1 truncate">{e.party ?? '—'}</span>
                <span className="text-[13px] text-text-3">{e.paidVia ? `Paid via ${e.paidVia}` : 'Paid via: not known yet'}</span>
                <span className="text-[12px] text-text-3">{e.proofs.map((k) => ({ screenshot: 'Screenshot', bill: 'Bill', text: 'Message' })[k]).join(' + ')}</span>
                {e.checked ? <Badge tone="bad">Not in bank</Badge> : <Badge tone="warn">Not checked yet</Badge>}
              </Link>
            </li>
          ))}
        </ul>
      )}
      <p className="border-t border-line px-4 py-2 text-[12px] text-text-3">Usually the money went through another bank account, or that bank’s statement for these dates has not come yet. Upload it and the match happens by itself.</p>
    </Card>
  );
}

/** Bank lines filter → "Unmatched proof": every proof that is not matched to a bank line, whatever the reason. */
function UnmatchedView({ notInBank, unchecked, clientId }: { notInBank: Props['notInBank']; unchecked: Props['unchecked']; clientId: string }) {
  if (!notInBank.length && !unchecked.length) return <EmptyState title="No unmatched proof" body="Every screenshot, bill and message in this period was found in the bank statement." />;
  return (
    <div className="p-3 [&>*:first-child]:mt-0">
      {notInBank.length ? <NotInBankCard items={notInBank} /> : null}
      <UncheckedProofsCard items={unchecked} clientId={clientId} />
    </div>
  );
}

function LinesCard(p: Props & { setParam: (k: string, v: string) => void }) {
  const router = useRouter();
  const toast = useToast();
  const wide = useWide();
  const parentRef = React.useRef<HTMLDivElement>(null);
  const [q, setQ] = React.useState(p.filters.q);
  const [over, setOver] = React.useState<Record<string, { matchState: string; ignoreReason: string | null }>>({});
  const [busy, setBusy] = React.useState<string | null>(null);
  const { setParam } = p;
  const showAccount = !p.account && p.accounts.length > 1;

  React.useEffect(() => setOver({}), [p.lines]);
  React.useEffect(() => {
    if (q === p.filters.q) return;
    const t = setTimeout(() => setParam('q', q.trim()), 350);
    return () => clearTimeout(t);
  }, [q, p.filters.q, setParam]);

  const rowH = wide ? 52 : 132;
  const virt = useVirtualizer({ count: p.lines.length, getScrollElement: () => parentRef.current, estimateSize: () => rowH, overscan: 10 });
  React.useEffect(() => virt.measure(), [rowH, virt]);

  async function ignore(l: LineRow, undo: boolean) {
    setBusy(l.id);
    setOver((o) => ({ ...o, [l.id]: undo ? { matchState: 'unmatched', ignoreReason: null } : { matchState: 'ignored', ignoreReason: 'no_proof_needed' } }));
    try {
      await api(`/api/statements/lines/${l.id}/ignore`, { json: undo ? { undo: true } : { reason: 'no_proof_needed' } });
      toast({
        text: undo ? 'Back in Missing proof' : 'Marked “No proof needed”',
        action: undo ? undefined : { label: 'Undo', onClick: () => void ignore(l, true) },
      });
      router.refresh();
    } catch (e) {
      setOver((o) => {
        const n = { ...o };
        delete n[l.id];
        return n;
      });
      toast({ text: (e as Error).message, tone: 'bad' });
    } finally {
      setBusy(null);
    }
  }

  const cols = `96px minmax(0,1fr) ${showAccount ? '150px ' : ''}128px 128px 136px 236px`;
  const status = (l: LineRow) => {
    const st = over[l.id] ?? l;
    const b = STATE_BADGE[st.matchState] ?? STATE_BADGE.unmatched!;
    return (
      <div className="flex min-w-0 items-center gap-2">
        {st.matchState === 'matched' && l.transactionId ? (
          <Link href={`/t/${l.transactionId}`} className="shrink-0"><Badge tone="ok">Matched</Badge></Link>
        ) : (
          <Badge tone={b.tone}>{st.matchState === 'ignored' ? (IGNORE_LABEL[st.ignoreReason ?? ''] ?? st.ignoreReason ?? 'Ignored') : b.label}</Badge>
        )}
        {p.canAct && st.matchState === 'ignored' ? (
          <Button size="sm" variant="ghost" className="min-h-11 md:min-h-9" loading={busy === l.id} onClick={() => ignore(l, true)}>Undo</Button>
        ) : null}
        {p.canAct && st.matchState === 'unmatched' ? (
          <Button size="sm" variant="ghost" className="min-h-11 whitespace-nowrap md:min-h-9" loading={busy === l.id} onClick={() => ignore(l, false)}>No proof needed</Button>
        ) : null}
      </div>
    );
  };

  const emptyText = () => {
    const acct = p.accounts.find((a) => a.id === p.account);
    if (p.filters.q || p.filters.state || p.filters.side) return { title: 'No lines match these filters', body: 'Clear the search or choose another filter.' };
    if (acct) return { title: `No statement for ${acct.label} in ${p.range.label}`, body: `Ask the client to send the ${acct.bankName} statement for ${p.range.label} in the WhatsApp group, or upload it here.` };
    return { title: `No bank lines in ${p.range.label}`, body: 'Ask the client to send the bank statements for this period in the WhatsApp group, or upload them here.' };
  };

  return (
    <Card className="mt-4">
      <div className="flex flex-col gap-3 border-b border-line px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-[15px] font-semibold">Bank lines <span className="num text-text-3">({p.totals.count.toLocaleString('en-IN')})</span></h2>
          <PeriodPicker from={p.range.from} to={p.range.to} preset={p.range.preset} label={p.range.label} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="max-w-full overflow-x-auto">
            <Segmented
              label="Match state"
              size="sm"
              value={p.filters.state || 'all'}
              onChange={(v) => setParam('state', v === 'all' ? '' : v)}
              options={[
                { value: 'all', label: 'All' },
                { value: 'matched', label: 'Matched' },
                { value: 'missing', label: 'Missing proof' },
                { value: 'ignored', label: 'Ignored' },
                { value: 'unmatched', label: `Unmatched proof (${p.notInBank.length + p.unchecked.length})` },
              ]}
            />
          </div>
          <Segmented
            label="Money in or out"
            size="sm"
            value={p.filters.side || 'all'}
            onChange={(v) => setParam('side', v === 'all' ? '' : v)}
            options={[
              { value: 'all', label: 'Both' },
              { value: 'in', label: 'Money in' },
              { value: 'out', label: 'Money out' },
            ]}
          />
          <div className="relative w-full sm:ml-auto sm:w-72">
            <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-3" aria-hidden />
            <input
              type="search"
              aria-label="Search narration or amount"
              placeholder="Search narration or amount"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              className="h-11 w-full rounded-[var(--radius-sm)] border border-line-strong bg-surface pl-9 pr-3 text-sm outline-none focus:border-gold md:h-10"
            />
          </div>
        </div>
      </div>

      {p.filters.state === 'unmatched' ? (
        <UnmatchedView notInBank={p.notInBank} unchecked={p.unchecked} clientId={p.client.id} />
      ) : !p.lines.length ? (
        <EmptyState {...emptyText()} />
      ) : (
        <>
          {wide ? (
            <div className="grid border-b border-line bg-surface-2 px-4 py-2" style={{ gridTemplateColumns: cols }}>
              <span className="micro">Date</span>
              <span className="micro">Narration</span>
              {showAccount ? <span className="micro">Account</span> : null}
              <span className="micro text-right">Money out</span>
              <span className="micro text-right">Money in</span>
              <span className="micro text-right">Balance</span>
              <span className="micro pl-4">Proof</span>
            </div>
          ) : null}
          <div ref={parentRef} className="h-[min(70vh,720px)] overflow-y-auto" role="list" aria-label="Bank lines">
            <div style={{ height: virt.getTotalSize(), position: 'relative' }}>
              {virt.getVirtualItems().map((v) => {
                const l = p.lines[v.index]!;
                return (
                  <div key={l.id} role="listitem" className="absolute inset-x-0 border-b border-line px-4" style={{ top: v.start, height: v.size }}>
                    {wide ? (
                      <div className="grid h-full items-center gap-x-2 text-sm" style={{ gridTemplateColumns: cols }}>
                        <span className="num text-text-2">{istDate(l.postedAt)}</span>
                        <span className="truncate" title={l.narration}>{l.narration}</span>
                        {showAccount ? <span className="truncate text-[13px] text-text-2">{l.account}</span> : null}
                        <span className="text-right">{l.debitPaise ? <Amount paise={l.debitPaise} /> : null}</span>
                        <span className="text-right">{l.creditPaise ? <Amount className="text-ok" paise={l.creditPaise} /> : null}</span>
                        <span className="text-right text-text-2">{l.balancePaise != null ? <Amount paise={l.balancePaise} /> : '—'}</span>
                        <span className="pl-4">{status(l)}</span>
                      </div>
                    ) : (
                      <div className="flex h-full flex-col justify-center gap-1 py-2">
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="num text-[13px] text-text-2">{istDate(l.postedAt)}</span>
                          {l.creditPaise ? <Amount className="font-semibold text-ok" paise={l.creditPaise} /> : <Amount className="font-semibold" sign="out" paise={l.debitPaise} />}
                        </div>
                        <div className="line-clamp-2 break-all text-[13px] text-text">{l.narration}</div>
                        {status(l)}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
          {p.truncated ? <p className="border-t border-line px-4 py-2 text-[12px] text-text-3">Showing the latest 20,000 lines — narrow the period to see older ones.</p> : null}
        </>
      )}
    </Card>
  );
}
