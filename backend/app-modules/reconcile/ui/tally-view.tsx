'use client';
import * as React from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Check, ChevronDown, ChevronRight, MessageCircle, Play, Share2, Undo2 } from 'lucide-react';
import { Badge, Button, Card, Dialog, EmptyState, KeyboardHint, PageHeader, Select, Stat, useToast } from '@ledgerlens/ui';
import type { PeriodPreset } from '@ledgerlens/core/periods';
import { cashTransferKind } from '@ledgerlens/core/line-rules';
import { api } from '../../shared/ui/fetch';
import { useLive } from '../../shared/ui/shell/live';
import { PeriodPicker } from '../../shared/ui/period-picker';
import { CoverageDonut, PerBankBars, WeeklyLine } from './charts';
import { ProofIcons } from '../../ledger/ui/proof-panel';
import { ShareWithClientDialog } from '../../reports/ui/share-with-client';
import { inr, istDate } from '../../shared/ui/format';
import { UncheckedProofsCard } from '../../review/ui/unchecked-proofs';

import type { TallyEntryRow as Entry, TallyLine as Line, TallyViewData } from '../server/tally-page';
export type { TallyViewData };

const IGNORE_REASONS: [string, string][] = [
  ['no_proof_needed', 'No proof needed'],
  ['bank_charge', 'Bank charge'],
  ['interest', 'Interest'],
  ['sms_charge', 'SMS charge'],
  ['gst_on_charges', 'GST on charges'],
  ['own_transfer', 'Own account transfer'],
];
const REASON_LABEL = Object.fromEntries(IGNORE_REASONS) as Record<string, string>;
const amt = (l: Line) => l.debitPaise || l.creditPaise;
const pct = (v: number) => `${Math.floor(v * 100)}%`;

/** `embedded`: shown inside Bookkeeping → "Compare with bank" for one company (no client picker, smaller header). */
export function TallyView({ clients, range, data, canReconcile, canAsk, canShare, embedded = false }: { clients: { id: string; name: string }[]; range: { from: string; to: string; preset: PeriodPreset; label: string }; data: TallyViewData | null; canReconcile: boolean; canAsk: boolean; canShare: boolean; embedded?: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const toast = useToast();
  const [running, setRunning] = React.useState(false);
  const [matchFor, setMatchFor] = React.useState<Line | null>(null);
  const [ignoreFor, setIgnoreFor] = React.useState<Line | null>(null);
  const [report, setReport] = React.useState(false);
  const [cursor, setCursor] = React.useState(0);
  const [openMatched, setOpenMatched] = React.useState(false);

  useLive((e) => {
    if (e.type === 'tally' && data && e.clientId === data.clientId) {
      setRunning(false);
      router.refresh();
    }
  });

  const setParam = (k: string, v: string | null) => {
    const p = new URLSearchParams(params.toString());
    if (v) p.set(k, v);
    else p.delete(k);
    router.push(`${pathname}?${p.toString()}`);
  };

  const r = data?.report;
  const missing = r?.buckets.missingProof ?? [];
  const labelOf = (id: string | null) => data?.banks.find((b) => b.id === id)?.label ?? '—';
  const allBanks = !data?.selected.length;
  // Coverage of an empty period is "nothing to compare", not 100%.
  const noLines = !!r && r.coverage.lines === 0;
  const switchTo = (h: { from: string; to: string }) => {
    const p = new URLSearchParams(params.toString());
    for (const k of ['period', 'preset']) p.delete(k);
    p.set('from', h.from);
    p.set('to', h.to);
    router.push(`${pathname}?${p.toString()}`);
  };

  async function run() {
    if (!data) return;
    setRunning(true);
    try {
      await api('/api/tally/run', { json: { clientId: data.clientId, from: range.from, to: range.to, accountIds: data.selected } });
      toast({ text: 'Reconciling — the page updates in a moment' });
      setTimeout(() => {
        setRunning(false);
        router.refresh();
      }, 8000);
    } catch (e) {
      setRunning(false);
      toast({ text: (e as Error).message });
    }
  }
  async function action(json: Record<string, unknown>, ok: string) {
    try {
      await api('/api/recon/action', { json });
      toast({ text: ok });
      router.refresh();
    } catch (e) {
      toast({ text: (e as Error).message });
    }
  }
  // A missing-proof line that is cash withdrawn / deposited: write it in the Bank and Cash books and match it.
  async function cashTransfer(l: Line, kind: 'withdrawal' | 'deposit') {
    if (!data) return;
    try {
      await api('/api/entries/transfer', { json: { clientId: data.clientId, kind, bankLineId: l.id } });
      toast({ text: `${kind === 'withdrawal' ? 'Cash withdrawal' : 'Cash deposit'} of ${inr(l.debitPaise || l.creditPaise)} added to the Cash Book and matched` });
      router.refresh();
    } catch (e) {
      toast({ text: (e as Error).message });
    }
  }
  async function ask(lineIds: string[]) {
    if (!data) return;
    try {
      await api('/api/tally/ask', { json: { clientId: data.clientId, lineIds } });
      toast({ text: lineIds.length === 1 ? 'Asked in the group' : `Asked for ${lineIds.length} proofs in one message` });
    } catch (e) {
      toast({ text: (e as Error).message });
    }
  }

  // Keyboard on the Missing proof table: J/K move, M match, I ignore, A ask.
  React.useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (/INPUT|TEXTAREA|SELECT/.test(t.tagName) || t.isContentEditable || e.metaKey || e.ctrlKey || e.altKey || document.querySelector('[role="dialog"]')) return;
      const k = e.key.toLowerCase();
      const cur = missing[cursor];
      if (k === 'j') setCursor((x) => Math.min(missing.length - 1, x + 1));
      else if (k === 'k') setCursor((x) => Math.max(0, x - 1));
      else if (k === 'm' && cur && canReconcile) setMatchFor(cur);
      else if (k === 'i' && cur && canReconcile) setIgnoreFor(cur);
      else if (k === 'a' && cur && canAsk) void ask([cur.id]);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  });

  if (!clients.length)
    return (
      <>
        <PageHeader title="Reconcile" />
        <Card><EmptyState title="No clients yet" body="Add a client and map its WhatsApp group first." action={<Link className="underline" href="/clients">Go to Clients</Link>} /></Card>
      </>
    );

  return (
    <>
      <PageHeader
        title={embedded ? 'Compare with bank' : 'Reconcile'}
        meta="Check the books against the bank statements. Missing proof = in the bank, but no screenshot, bill or message."
        actions={
          data && canReconcile ? (
            <Button variant="accent" loading={running} onClick={run} className="min-h-11">
              <Play size={15} /> Reconcile now
            </Button>
          ) : null
        }
      />
      <div className="mb-4 flex flex-col gap-3 lg:flex-row lg:flex-wrap lg:items-center">
        {embedded ? null : (
          <Select aria-label="Client" className="h-10 w-full text-sm lg:w-56" value={data?.clientId ?? ''} onChange={(e) => setParam('client', e.target.value)}>
            {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        )}
        <PeriodPicker from={range.from} to={range.to} preset={range.preset} label={range.label} />
        {data?.banks.length ? (
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Banks">
            <Chip on={allBanks} onClick={() => setParam('banks', null)}>All banks</Chip>
            {data.banks.map((b) => {
              const on = data.selected.includes(b.id);
              return (
                <Chip key={b.id} on={on} onClick={() => setParam('banks', (on ? data.selected.filter((x) => x !== b.id) : [...data.selected, b.id]).join(',') || null)}>
                  {b.label}
                </Chip>
              );
            })}
          </div>
        ) : null}
        {data && canShare ? (
          <Button variant="secondary" className="min-h-10 lg:ml-auto" onClick={() => setReport(true)}>
            <Share2 size={15} /> Share with client
          </Button>
        ) : null}
      </div>

      {!data || !r ? null : !data.banks.length ? (
        <Card><EmptyState title="No bank accounts yet" body="Upload this client's bank statement — the account is created from it." action={<Link className="underline" href={`/statements/${data.clientId}?upload=1`}>Upload statement</Link>} /></Card>
      ) : (
        <>
          {noLines ? (
            <div role="status" className="mb-4 flex flex-col gap-2 rounded-[var(--radius-sm)] border border-warn/40 bg-warn-tint px-4 py-3 text-sm sm:flex-row sm:items-center">
              <span className="flex-1">
                No bank lines for {allBanks ? 'this company' : 'the chosen bank'} in {range.label}, so there is nothing to compare yet.
                {data.hint && data.hint.from !== range.from ? <> The latest statement lines are from <span className="font-medium">{data.hint.label}</span>.</> : null}
              </span>
              {data.hint && data.hint.from !== range.from ? (
                <Button variant="secondary" className="min-h-11 sm:min-h-9" onClick={() => switchTo(data.hint!)}>Switch to {data.hint.label}</Button>
              ) : null}
            </div>
          ) : null}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Coverage" value={noLines ? '—' : pct(r.coverage.byCount)} sub={noLines ? `No bank lines in ${range.label}` : `${pct(r.coverage.byValue)} of the money`} />
            <Stat label="Missing proof" value={<span className={missing.length ? 'text-bad' : ''}>{missing.length}</span>} sub={inr(missing.reduce((s, l) => s + amt(l), 0))} />
            <Stat label="Proof not in bank" value={r.buckets.proofNotInBank.length} sub={inr(r.buckets.proofNotInBank.reduce((s, e) => s + e.amountPaise, 0))} />
            <Stat label="Matched" value={r.buckets.matched.length} sub={`Bank out ${inr(r.totals.bankDebits)} · in ${inr(r.totals.bankCredits)}`} />
          </div>

          <div className="mt-4 grid gap-3 lg:grid-cols-[220px_1fr_1fr]">
            <Card className="h-48 p-3"><CoverageDonut byCount={r.coverage.byCount} matched={r.buckets.matched.length} missing={missing.length} /></Card>
            <Card className="h-48 p-3">
              <h3 className="micro mb-1">By bank</h3>
              <div className="h-36"><PerBankBars data={r.coverage.perAccount.map((a) => ({ bank: labelOf(a.accountId), matched: a.matchedCount, missing: a.missingCount }))} /></div>
            </Card>
            <Card className="h-48 p-3">
              <h3 className="micro mb-1">Coverage by week</h3>
              <div className="h-36"><WeeklyLine data={r.coverage.perWeek.map((w) => ({ week: istDate(`${w.weekStart}T00:00:00+05:30`).slice(0, 6), coverage: w.byCount }))} /></div>
            </Card>
          </div>

          {!data.statements ? (
            <p className="mt-4 rounded-[var(--radius-sm)] bg-warn-tint px-3 py-2 text-[13px]">No bank statement for this client yet — <Link className="underline" href={`/statements/${data.clientId}?upload=1`}>upload one</Link> or ask the client to send it in the group.</p>
          ) : null}

          {/* 1. Missing proof */}
          <Section
            title="Missing proof"
            hint="In the bank statement, but no proof was sent."
            count={missing.length}
            tone="bad"
            action={
              missing.length && canAsk ? (
                <Button size="sm" variant="secondary" className="min-h-10" onClick={() => ask(missing.slice(0, 20).map((l) => l.id))}>
                  <MessageCircle size={14} /> Request all missing proofs{missing.length > 20 ? ' (first 20)' : ''}
                </Button>
              ) : null
            }
          >
            {missing.length ? (
              <LineTable
                lines={missing}
                labelOf={labelOf}
                cursor={cursor}
                onRow={setCursor}
                actions={(l) => (
                  <>
                    {canReconcile && cashTransferKind(l) ? (
                      <Button size="sm" variant="secondary" className="min-h-10" title="Adds it to the Cash Book as cash in hand and matches this line" onClick={() => void cashTransfer(l, cashTransferKind(l)!)}>
                        {cashTransferKind(l) === 'withdrawal' ? 'Cash withdrawal' : 'Cash deposit'}
                      </Button>
                    ) : null}
                    {canReconcile ? <Button size="sm" variant="ghost" className="min-h-10" onClick={() => setMatchFor(l)}>Match</Button> : null}
                    {canReconcile ? <Button size="sm" variant="ghost" className="min-h-10" onClick={() => setIgnoreFor(l)}>No proof needed</Button> : null}
                    {canAsk ? <Button size="sm" variant="ghost" className="min-h-10" onClick={() => ask([l.id])}>Ask for proof</Button> : null}
                  </>
                )}
              />
            ) : (
              <p className="px-4 py-6 text-center text-sm text-text-3">{noLines ? `No bank lines in ${range.label}.` : 'Every bank transaction in this period has proof. 🎉'}</p>
            )}
            <div className="hidden flex-wrap gap-x-4 border-t border-line px-4 py-2 md:flex">
              <KeyboardHint keys={['J', 'K']} label="move" />
              <KeyboardHint keys={['M']} label="match" />
              <KeyboardHint keys={['I']} label="no proof needed" />
              <KeyboardHint keys={['A']} label="ask in group" />
            </div>
          </Section>

          {/* 2. Proof not in bank */}
          <Section title="Proof not in bank" hint="Proof was sent, but no matching line in the chosen bank statements." count={r.buckets.proofNotInBank.length} tone="warn">
            {r.buckets.proofNotInBank.length ? (
              <EntryTable entries={r.buckets.proofNotInBank} labelOf={labelOf} />
            ) : (
              <p className="px-4 py-6 text-center text-sm text-text-3">Every proof was found in the bank.</p>
            )}
          </Section>

          <UncheckedProofsCard items={data.unchecked} clientId={data.clientId} />

          {/* 3. Ignored */}
          <Section title="Ignored" hint="Bank charges, interest and other lines that need no proof." count={r.buckets.ignored.length} tone="neutral">
            {r.buckets.ignored.length ? (
              <LineTable
                lines={r.buckets.ignored}
                labelOf={labelOf}
                reason
                actions={(l) => (canReconcile ? <Button size="sm" variant="ghost" className="min-h-10" onClick={() => action({ action: 'unignore_line', bankLineId: l.id }, 'Moved back to Missing proof')}><Undo2 size={14} /> Undo</Button> : null)}
              />
            ) : (
              <p className="px-4 py-6 text-center text-sm text-text-3">Nothing ignored.</p>
            )}
          </Section>

          {/* 4. Matched (collapsed) */}
          <Card className="mt-4">
            <button type="button" onClick={() => setOpenMatched((o) => !o)} className="flex min-h-12 w-full items-center gap-2 px-4 py-3 text-left">
              {openMatched ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
              <span className="font-medium">Matched</span>
              <Badge tone="ok">{r.buckets.matched.length}</Badge>
              <span className="text-[13px] text-text-3">Bank line and proof agree.</span>
            </button>
            {openMatched ? (
              <ul className="divide-y divide-line border-t border-line">
                {r.buckets.matched.map(({ line, entry }) => (
                  <li key={line.id} className="flex flex-col gap-1 px-4 py-2.5 text-sm md:flex-row md:items-center md:gap-4">
                    <span className="num w-28 shrink-0 text-text-2">{istDate(line.postedAt)}</span>
                    <span className="num w-32 shrink-0 font-medium">{inr(amt(line))} {line.debitPaise ? 'out' : 'in'}</span>
                    <span className="min-w-0 flex-1 truncate text-text-2">{line.narration}</span>
                    <span className="flex items-center gap-2">
                      <ProofIcons kinds={entry.proofs.map((p) => p.kind)} onOpen={() => router.push(`/t/${entry.id}`)} />
                      <Link className="text-[13px] underline" href={`/t/${entry.id}`}>#{entry.shortId}</Link>
                      {canReconcile ? <Button size="sm" variant="ghost" className="min-h-10" onClick={() => action({ action: 'unmatch', transactionId: entry.id }, 'Unmatched')}>Unmatch</Button> : null}
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}
          </Card>
        </>
      )}

      {matchFor && data ? <MatchDialog line={matchFor} clientId={data.clientId} onClose={() => setMatchFor(null)} onPick={(id) => { setMatchFor(null); void action({ action: 'match', transactionId: id, bankLineId: matchFor.id }, 'Matched by hand'); }} /> : null}
      {ignoreFor ? (
        <IgnoreDialog
          line={ignoreFor}
          onClose={() => setIgnoreFor(null)}
          onPick={(reason) => {
            const id = ignoreFor.id;
            setIgnoreFor(null);
            void action({ action: 'ignore_line', bankLineId: id, reason }, `Marked: ${REASON_LABEL[reason]}`);
          }}
        />
      ) : null}
      {report && data ? <ShareWithClientDialog clientId={data.clientId} clientName={clients.find((c) => c.id === data.clientId)?.name ?? ''} onClose={() => setReport(false)} /> : null}
    </>
  );
}

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} className={`min-h-10 rounded-full border px-3 text-[13px] ${on ? 'border-gold bg-gold-tint font-medium' : 'border-line bg-surface text-text-2 hover:bg-surface-2'}`}>
      {on ? <Check size={13} className="mr-1 inline" /> : null}
      {children}
    </button>
  );
}

function Section({ title, hint, count, tone, action, children }: { title: string; hint: string; count: number; tone: 'bad' | 'warn' | 'neutral'; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <Card className="mt-4">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">
        <h2 className="font-medium">{title}</h2>
        <Badge tone={count ? tone : 'neutral'}>{count}</Badge>
        <span className="text-[13px] text-text-3">{hint}</span>
        {action ? <span className="ml-auto">{action}</span> : null}
      </div>
      {children}
    </Card>
  );
}

function LineTable({ lines, labelOf, actions, cursor, onRow, reason }: { lines: Line[]; labelOf: (id: string | null) => string; actions: (l: Line) => React.ReactNode; cursor?: number; onRow?: (i: number) => void; reason?: boolean }) {
  return (
    <>
      <table className="hidden w-full text-sm md:table">
        <thead className="text-left text-[12px] text-text-3">
          <tr>
            <th className="px-4 py-2 font-normal">Date</th>
            <th className="px-2 py-2 font-normal">Bank</th>
            <th className="px-2 py-2 font-normal">Narration</th>
            <th className="px-2 py-2 text-right font-normal">Amount</th>
            <th className="px-2 py-2 font-normal">Ref</th>
            <th className="px-4 py-2" />
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {lines.map((l, i) => (
            <tr key={l.id} onClick={() => onRow?.(i)} className={cursor === i ? 'bg-surface-2' : undefined} aria-selected={cursor === i}>
              <td className="num px-4 py-2 whitespace-nowrap">{istDate(l.postedAt)}</td>
              <td className="px-2 py-2 whitespace-nowrap">{labelOf(l.accountId)}</td>
              <td className="max-w-md truncate px-2 py-2 text-text-2" title={l.narration}>{l.narration}{reason && l.ignoreReason ? <Badge className="ml-2">{REASON_LABEL[l.ignoreReason] ?? l.ignoreReason}</Badge> : null}</td>
              <td className="num px-2 py-2 text-right whitespace-nowrap">{inr(amt(l))} <span className="text-text-3">{l.debitPaise ? 'out' : 'in'}</span></td>
              <td className="num px-2 py-2 text-text-3">{l.refNo ?? '—'}</td>
              <td className="px-4 py-1 text-right whitespace-nowrap">{actions(l)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <ul className="divide-y divide-line md:hidden">
        {lines.map((l) => (
          <li key={l.id} className="flex flex-col gap-1 px-4 py-3">
            <div className="flex items-baseline justify-between gap-2">
              <span className="num font-medium">{inr(amt(l))} <span className="text-[12px] text-text-3">{l.debitPaise ? 'money out' : 'money in'}</span></span>
              <span className="num text-[13px] text-text-3">{istDate(l.postedAt)}</span>
            </div>
            <div className="text-[13px] text-text-2">{labelOf(l.accountId)} · <span className="break-all">{l.narration}</span></div>
            {reason && l.ignoreReason ? <Badge>{REASON_LABEL[l.ignoreReason] ?? l.ignoreReason}</Badge> : null}
            <div className="-ml-2 flex flex-wrap gap-1">{actions(l)}</div>
          </li>
        ))}
      </ul>
    </>
  );
}

function EntryTable({ entries, labelOf }: { entries: Entry[]; labelOf: (id: string | null) => string }) {
  return (
    <ul className="divide-y divide-line">
      {entries.map((e) => (
        <li key={e.id}>
          <Link href={`/t/${e.id}`} className="flex min-h-12 flex-col gap-1 px-4 py-2.5 text-sm hover:bg-surface-2 md:flex-row md:items-center md:gap-4">
            <span className="num w-28 shrink-0 text-text-2">{istDate(e.txnAt)}</span>
            <span className="num w-36 shrink-0 font-medium">{inr(e.amountPaise)} <span className="text-[12px] font-normal text-text-3">{e.direction === 'inflow' ? 'in' : 'out'}</span></span>
            <span className="min-w-0 flex-1 truncate">{e.partyName ?? '—'}{e.utr ? <span className="num text-text-3"> · UTR {e.utr}</span> : null}</span>
            <span className="text-[13px] text-text-3">{e.accountId ? labelOf(e.accountId) : 'Paid via: not known yet'}</span>
            <ProofIcons kinds={e.proofs.map((p) => p.kind)} />
          </Link>
        </li>
      ))}
    </ul>
  );
}

type Cand = { id: string; shortId: string; amountPaise: number | null; txnAt: string | null; partyName: string | null; utr: string | null; reconState: string; source: string };
function MatchDialog({ line, clientId, onClose, onPick }: { line: Line; clientId: string; onClose: () => void; onPick: (id: string) => void }) {
  const [c, setC] = React.useState<Cand[] | null>(null);
  React.useEffect(() => {
    void api<{ candidates: Cand[] }>(`/api/tally/candidates?lineId=${line.id}&clientId=${clientId}`).then((r) => setC(r.candidates));
  }, [line.id, clientId]);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Match by hand">
      <p className="mb-3 text-sm text-text-2">
        <span className="num font-medium">{inr(amt(line))}</span> on <span className="num">{istDate(line.postedAt)}</span> · {line.narration}
      </p>
      {!c ? (
        <p className="text-sm text-text-3">Looking for entries with the same amount (±3 days)…</p>
      ) : !c.length ? (
        <p className="text-sm text-text-3">No entry with the same amount within 3 days. Ask the client for proof instead.</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {c.map((x) => (
            <li key={x.id}>
              <button type="button" onClick={() => onPick(x.id)} className="flex min-h-12 w-full items-center gap-3 rounded-[var(--radius-sm)] border border-line px-3 py-2 text-left text-sm hover:bg-surface-2">
                <span className="num">{istDate(x.txnAt)}</span>
                <span className="num font-medium">{inr(x.amountPaise)}</span>
                <span className="min-w-0 flex-1 truncate text-text-2">{x.partyName ?? '—'}{x.utr ? ` · UTR ${x.utr}` : ''}</span>
                {x.reconState === 'matched' || x.reconState === 'manually_matched' ? <Badge tone="warn">already matched</Badge> : null}
              </button>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}

function IgnoreDialog({ line, onClose, onPick }: { line: Line; onClose: () => void; onPick: (reason: string) => void }) {
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="No proof needed">
      <p className="mb-3 text-sm text-text-2">
        <span className="num font-medium">{inr(amt(line))}</span> · {line.narration}
      </p>
      <div className="grid gap-2 sm:grid-cols-2">
        {IGNORE_REASONS.map(([v, l]) => (
          <Button key={v} variant="secondary" className="min-h-11" onClick={() => onPick(v)}>{l}</Button>
        ))}
      </div>
    </Dialog>
  );
}
