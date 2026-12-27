'use client';
import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ChevronLeft, Copy, MessageCircle, Search } from 'lucide-react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Badge, Button, Card, EmptyState, Input, Segmented, Select, cn, useToast } from '@ledgerlens/ui';
import type { PeriodPreset } from '@ledgerlens/core/periods';
import { PeriodPicker } from '../../shared/ui/period-picker';
import { useLive } from '../../shared/ui/shell/live';
import { buildAuditosFiles, suspenseEntries } from './auditos-export';
import { PROOF_ICON, PROOF_LABEL } from './proof-panel';
import { inr, istDate, istTime } from '../../shared/ui/format';
import { TallyBadge } from '../../bookkeeping/ui/parts';
import { matchesSearch } from '../../bookkeeping/ui/day-book';
import { entriesOf, PENDING_LABEL, runningBalance, type BookEntry, type ClientBooks, type PendingBankLine } from '@ledgerlens/core/books-model';

type Side = 'all' | 'in' | 'out';
type Row =
  | { kind: 'day'; key: string; date: string; inPaise: number; outPaise: number; balancePaise: number; count: number }
  | { kind: 'entry'; key: string; entry: BookEntry; balancePaise: number };

const istDay = (iso: string) => new Date(new Date(iso).getTime() + 330 * 60_000).toISOString().slice(0, 10);
const DESKTOP = '72px minmax(140px,1fr) minmax(160px,1.4fr) 128px 128px minmax(130px,170px) 70px 130px 104px 132px';

/** Where an entry stands in the client's Books company (Ledger → Books on its own). */
/** `dealt`: its voucher stands in Books, or a person skipped it. Anything else can be copied to Books. */
export type BooksStatus = Record<string, { status: 'posted' | 'skipped' | 'failed'; error: string | null; dealt: boolean }>;

/**
 * Ledger (read-only): one company's entries grouped by day, newest first. Each day header shows money in, money out
 * and the running balance at the end of that day; each entry shows its time, party, narration, amount, paid via,
 * proofs and tally status. Clicking an entry opens the entry page. Editing lives in Bookkeeping.
 */
/** Where the Ledger page leaves the files for the Books import page (read and removed there). */
const BOOKS_HANDOFF_KEY = 'll.books-import-handoff';

export function LedgerDays({ data, period, initialGroup, booksCompanyId = null, booksAuto = true, booksStatus = {} }: {
  data: ClientBooks;
  period: { from: string; to: string; preset: PeriodPreset; label: string };
  initialGroup: string;
  booksCompanyId?: string | null;
  booksAuto?: boolean;
  booksStatus?: BooksStatus;
}) {
  const router = useRouter();
  // A new entry reached Books (or a WhatsApp photo was read for this client): show it without a manual reload.
  useLive((e) => {
    if ((e.type === 'books' && e.clientId === data.client.id) || (e.type === 'capture' && e.transactionId)) router.refresh();
  });
  const [autoBusy, setAutoBusy] = React.useState(false);
  const toggleAuto = async () => {
    setAutoBusy(true);
    try {
      const r = await fetch(`/api/clients/${data.client.id}/books-auto`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ on: !booksAuto }) });
      if (r.ok) router.refresh();
    } finally {
      setAutoBusy(false);
    }
  };
  const [account, setAccount] = React.useState('all');
  const [side, setSide] = React.useState<Side>('all');
  const [q, setQ] = React.useState('');
  const [group, setGroup] = React.useState(initialGroup);
  const labelOf = React.useMemo(() => {
    const m = new Map(data.accounts.map((a) => [a.id, a.label]));
    return (id: string | null) => (id ? (m.get(id) ?? 'Unknown account') : 'Not known yet');
  }, [data.accounts]);

  const { rows, matched, totalIn, totalOut, closing } = React.useMemo(() => {
    // Balance follows the chosen account (or every account); search / in-out / group only filter what is listed.
    const chosen = account === 'all' ? data.accounts : data.accounts.filter((a) => a.id === account);
    const scoped = account === 'all' ? data.entries : entriesOf(data.entries, [account]);
    const opening = chosen.reduce((s, a) => s + a.broughtForwardPaise, 0);
    const run = runningBalance(opening, scoped);
    const needle = q.trim();
    const days = new Map<string, { inPaise: number; outPaise: number; balancePaise: number; list: { entry: BookEntry; balancePaise: number }[] }>();
    let tIn = 0;
    let tOut = 0;
    let n = 0;
    for (const r of run.rows) {
      const d = istDay(r.entry.txnAt);
      const day = days.get(d) ?? { inPaise: 0, outPaise: 0, balancePaise: 0, list: [] };
      if (r.entry.direction === 'in') day.inPaise += r.entry.amountPaise;
      else day.outPaise += r.entry.amountPaise;
      day.balancePaise = r.balancePaise; // ascending → last one is the day's closing balance
      const show = (side === 'all' || r.entry.direction === side) && (!group || r.entry.groupId === group) && matchesSearch(r.entry, needle, labelOf);
      if (show) {
        day.list.push(r);
        n++;
        if (r.entry.direction === 'in') tIn += r.entry.amountPaise;
        else tOut += r.entry.amountPaise;
      }
      days.set(d, day);
    }
    const out: Row[] = [];
    for (const d of [...days.keys()].sort().reverse()) {
      const day = days.get(d)!;
      if (!day.list.length) continue;
      out.push({ kind: 'day', key: `d-${d}`, date: d, inPaise: day.inPaise, outPaise: day.outPaise, balancePaise: day.balancePaise, count: day.list.length });
      for (const e of [...day.list].reverse()) out.push({ kind: 'entry', key: e.entry.id, entry: e.entry, balancePaise: e.balancePaise });
    }
    return { rows: out, matched: n, totalIn: tIn, totalOut: tOut, closing: run.closingPaise };
  }, [data, account, side, q, group, labelOf]);

  // One click: both files go to the Books import page (its Ledgers and Vouchers boxes come filled in, ready to
  // Validate → Import). No Books company for this client yet → Books opens with "New company" ready for it.
  // Only entries that are not in Books yet are sent. A transfer is one voucher, so either side in Books settles both.
  const toCopy = React.useMemo(() => {
    const moved = new Set(data.entries.flatMap((e) => (e.transferId && booksStatus[e.id]?.dealt ? [e.transferId] : [])));
    return rows.flatMap((r) => (r.kind === 'entry' && !booksStatus[r.entry.id]?.dealt && !(r.entry.transferId && moved.has(r.entry.transferId)) ? [r.entry] : []));
  }, [rows, data.entries, booksStatus]);
  const sendToBooks = () => {
    const files = buildAuditosFiles(toCopy, (id) => (id ? labelOf(id) : null), data.entries);
    try {
      localStorage.setItem(BOOKS_HANDOFF_KEY, JSON.stringify({
        clientId: data.client.id, clientName: data.client.name, ledgers: files.ledgers, vouchers: files.vouchers, at: Date.now(),
      }));
    } catch {
      return;
    }
    window.location.href = booksCompanyId ? `/auditos-books/companies/${booksCompanyId}/utilities` : '/auditos-books/companies?new=1';
  };

  // What the client must explain this period: bank lines waiting (they belong to no WhatsApp group) and entries nothing
  // explains (the chosen group only, when one is chosen). One message asks about all of them.
  const toast = useToast();
  const suspense = React.useMemo(
    () => [...suspenseEntries(group ? data.entries.filter((e) => e.groupId === group) : data.entries, (id) => (id ? labelOf(id) : null)), ...(group ? [] : data.pending)],
    [data.entries, data.pending, group, labelOf],
  );
  const [asking, setAsking] = React.useState(false);
  const askClient = async () => {
    const ask = [...suspense].sort((a, b) => a.txnAt.localeCompare(b.txnAt)).slice(0, 500);
    setAsking(true);
    try {
      const r = await fetch(`/api/clients/${data.client.id}/ask-suspense`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ txIds: ask.map((e) => e.id), ...(group ? { groupId: group } : {}) }),
      });
      const j = (await r.json().catch(() => ({}))) as { asked?: number; error?: string; message?: string };
      toast({ text: r.ok ? `Asked the client in WhatsApp about ${j.asked ?? ask.length} ${(j.asked ?? ask.length) === 1 ? 'payment' : 'payments'}` : (j.error ?? j.message ?? 'Could not send the message') });
    } finally {
      setAsking(false);
    }
  };

  const ref = React.useRef<HTMLDivElement>(null);
  const wide = useWide();
  // The rows' real heights: a wrong guess makes the list work out the place of every later row again as each one appears.
  const heights = wide ? { day: 43, entry: 49 } : { day: 88, entry: 104 };
  const v = useVirtualizer({ count: rows.length, getScrollElement: () => ref.current, estimateSize: (i) => heights[rows[i]!.kind], overscan: 6 });
  React.useEffect(() => v.measure(), [v, wide]);

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-3 pb-4">
        <div className="min-w-0">
          <Link href={`/ledger?from=${period.from}&to=${period.to}`} className="-ml-1 inline-flex min-h-11 items-center gap-1 text-[13px] text-text-3 hover:text-text sm:min-h-0">
            <ChevronLeft size={14} /> Ledger
          </Link>
          <h1 className="truncate text-[28px] font-semibold leading-[1.2] tracking-tight">{data.client.name}</h1>
          <p className="text-[13px] text-text-3">Day-to-day ledger · approved entries only (items waiting in <Link className="underline" href={`/review?client=${data.client.id}`}>Review</Link> appear once approved) · <Link className="underline" href={`/books/${data.client.id}?from=${period.from}&to=${period.to}`}>Open Bookkeeping</Link> to add or fix entries</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="secondary" disabled={!suspense.length} loading={asking} onClick={() => void askClient()} data-testid="ask-suspense"
            title={suspense.length ? `Send one WhatsApp message to the client's group listing ${suspense.length > 500 ? 'the first 500 of ' : suspense.length === 1 ? 'the ' : 'all '}${suspense.length} ${suspense.length === 1 ? 'payment' : 'payments'} nothing explains yet, asking for the bill or who / what it was.` : 'Nothing to ask the client this period.'}>
            <MessageCircle size={14} aria-hidden /> Ask client{suspense.length ? ` · ${suspense.length} to clarify` : ''}
          </Button>
          <Button size="sm" variant="secondary" loading={autoBusy} onClick={() => void toggleAuto()} aria-pressed={booksAuto} data-testid="books-auto"
            title={booksAuto ? 'On: every entry in this Ledger goes into Books by itself (ledgers, then the voucher). Click to stop.' : 'Off: entries stay here until you send them. Click to post them into Books by themselves.'}>
            Auto to Books: {booksAuto ? 'On' : 'Off'}
          </Button>
          <Button size="sm" variant="primary" disabled={!toCopy.length} onClick={sendToBooks} title={!toCopy.length ? 'Everything listed here is already in Books.' : booksCompanyId ? 'Open Books → Import with the ledgers and vouchers filled in. Validate and import Ledgers first, then Vouchers.' : 'This client has no Books company yet: Books opens to create one, then the import comes filled in.'} data-testid="copy-to-books">
            <Copy size={14} aria-hidden /> Copy to Books{toCopy.length ? ` (${toCopy.length})` : ''}
          </Button>
          <PeriodPicker from={period.from} to={period.to} preset={period.preset} label={period.label} />
        </div>
      </div>

      <div className="mb-3 flex flex-col gap-2 lg:flex-row lg:flex-wrap lg:items-center">
        <Select aria-label="Account" className="h-11 w-full text-sm lg:h-10 lg:w-60" value={account} onChange={(e) => setAccount(e.target.value)}>
          <option value="all">All accounts (bank + cash)</option>
          {data.accounts.map((a) => <option key={a.id} value={a.id}>{a.label}{a.archived ? ' (closed)' : ''}</option>)}
        </Select>
        {data.groups.length > 1 ? (
          <Select aria-label="WhatsApp group" className="h-11 w-full text-sm lg:h-10 lg:w-56" value={group} onChange={(e) => setGroup(e.target.value)}>
            <option value="">All groups</option>
            {data.groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
          </Select>
        ) : null}
        <Segmented label="Money" value={side} onChange={setSide} options={[{ value: 'all', label: 'All' }, { value: 'in', label: 'Money in' }, { value: 'out', label: 'Money out' }]} />
        <div className="relative w-full lg:w-72">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-3" aria-hidden />
          <Input aria-label="Search the ledger" placeholder="Search party, note, amount, UTR…" className="h-11 w-full pl-9 text-sm lg:h-10" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
      </div>

      <div className="mb-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
        <Fig label="Entries" value={new Intl.NumberFormat('en-IN').format(matched)} testId="row-count" />
        <Fig label="Money in" value={inr(totalIn)} tone="ok" />
        <Fig label="Money out" value={inr(totalOut)} />
        <Fig label={`Balance on ${istDate(`${period.to}T12:00:00+05:30`)}`} value={inr(closing)} />
      </div>

      {!rows.length ? (
        <Card>
          <EmptyState
            title={data.entries.length ? 'Nothing matches these filters' : `No entries in ${period.label}`}
            body={data.entries.length ? 'Clear the search or choose All accounts.' : 'A screenshot is filed on the date printed on it, which may be an earlier month.'}
            action={data.entries.length ? undefined : <Link className="underline underline-offset-2" href={`/ledger/${data.client.id}?preset=this_fy`}>Show the whole year</Link>}
          />
        </Card>
      ) : (
        <Card className="overflow-hidden">
          <div className="hidden border-b border-line bg-surface-2 px-4 py-2 text-[12px] text-text-3 lg:grid" style={{ gridTemplateColumns: DESKTOP, gap: 12 }}>
            <span>Time</span>
            <span>Party</span>
            <span>Narration</span>
            <span className="text-right">Money in</span>
            <span className="text-right">Money out</span>
            <span>Paid via</span>
            <span>Proof</span>
            <span>Reconciled</span>
            <span>Books</span>
            <span className="text-right">Balance</span>
          </div>
          <div ref={ref} data-testid="ledger-scroll" className="max-h-[calc(100dvh-330px)] min-h-80 overflow-y-auto overscroll-contain" aria-label="Ledger entries by day">
            <div style={{ height: v.getTotalSize(), position: 'relative' }}>
              {v.getVirtualItems().map((vi) => {
                const r = rows[vi.index]!;
                return (
                  <div key={r.key} data-index={vi.index} ref={v.measureElement} style={{ position: 'absolute', top: 0, left: 0, width: '100%', transform: `translateY(${vi.start}px)` }}>
                    {r.kind === 'day' ? <DayHeader r={r} /> : <EntryRow wide={wide} r={r} paidVia={labelOf(r.entry.bookAccountId ?? r.entry.accountId)} books={booksStatus[r.entry.id]} />}
                  </div>
                );
              })}
            </div>
          </div>
        </Card>
      )}
      <PendingBankLines lines={data.pending} account={account} labelOf={labelOf} />
    </>
  );
}

const PENDING_TONE = { unmatched: 'warn', clarification: 'info', confirmation: 'info' } as const;
/** Bank statement lines with no match yet: reconciliation evidence only, in none of the figures above. */
function PendingBankLines({ lines, account, labelOf }: { lines: PendingBankLine[]; account: string; labelOf: (id: string | null) => string }) {
  const list = account === 'all' ? lines : lines.filter((l) => l.accountId === account);
  if (!list.length) return null;
  return (
    <Card className="mt-4 overflow-hidden" data-testid="pending-bank-lines">
      <div className="border-b border-line bg-surface-2 px-4 py-2.5">
        <h2 className="text-sm font-semibold">Bank lines waiting · {list.length}</h2>
        <p className="text-[12px] text-text-3">Seen on the bank statement only. Not counted in the Ledger or Books until a proof matches or someone says what they were.</p>
      </div>
      <div className="max-h-96 overflow-auto">
        <table className="w-full min-w-[720px] text-sm">
          <thead className="text-left text-[12px] text-text-3">
            <tr>
              <th className="px-4 py-2 font-normal">Date</th>
              <th className="px-3 py-2 font-normal">Description</th>
              <th className="px-3 py-2 text-right font-normal">Debit</th>
              <th className="px-3 py-2 text-right font-normal">Credit</th>
              <th className="px-3 py-2 font-normal">Bank account</th>
              <th className="px-4 py-2 font-normal">Status</th>
            </tr>
          </thead>
          <tbody>
            {list.map((l) => (
              <tr key={l.id} className="border-t border-line hover:bg-surface-2">
                <td className="num whitespace-nowrap px-4 py-2.5">{istDate(l.txnAt)}</td>
                <td className="max-w-[360px] px-3 py-2.5">
                  <Link href={`/t/${l.id}`} prefetch={false} className="block truncate underline-offset-2 hover:underline" title={l.description}>{l.description || '—'}</Link>
                  {l.suggestion ? <span className="block text-[12px] text-text-3">{l.suggestion}</span> : null}
                </td>
                <td className="num whitespace-nowrap px-3 py-2.5 text-right">{l.direction === 'out' ? inr(l.amountPaise) : '—'}</td>
                <td className="num whitespace-nowrap px-3 py-2.5 text-right text-ok">{l.direction === 'in' ? inr(l.amountPaise) : '—'}</td>
                <td className="px-3 py-2.5 text-text-2">{labelOf(l.accountId)}</td>
                <td className="whitespace-nowrap px-4 py-2.5"><Badge tone={PENDING_TONE[l.status]}>{PENDING_LABEL[l.status]}</Badge></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function Fig({ label, value, tone, testId }: { label: string; value: string; tone?: 'ok'; testId?: string }) {
  return (
    <div className="rounded-[var(--radius-sm)] border border-line bg-surface px-3 py-2">
      <div className="text-[12px] text-text-3">{label}</div>
      <div data-testid={testId} className={cn('num font-medium', tone === 'ok' && 'text-ok')}>{value}</div>
    </div>
  );
}

/** Desktop table (Tailwind `lg`) or phone card: a row builds only the one on screen, which keeps scrolling smooth. */
function useWide() {
  return React.useSyncExternalStore(
    (cb) => {
      const m = window.matchMedia('(min-width: 1024px)');
      m.addEventListener('change', cb);
      return () => m.removeEventListener('change', cb);
    },
    () => window.matchMedia('(min-width: 1024px)').matches,
    () => true,
  );
}

const DayHeader = React.memo(function DayHeader({ r }: { r: Extract<Row, { kind: 'day' }> }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-y border-line bg-surface-2 px-4 py-2.5 text-[13px]">
      <span className="num font-semibold text-text">{istDate(`${r.date}T12:00:00+05:30`)}</span>
      <span className="text-text-3">{r.count} entr{r.count === 1 ? 'y' : 'ies'}</span>
      <span className="ml-auto flex flex-wrap gap-x-4">
        <span>In <span className="num font-medium text-ok">{inr(r.inPaise)}</span></span>
        <span>Out <span className="num font-medium">{inr(r.outPaise)}</span></span>
        <span>Balance <span className="num font-semibold">{inr(r.balancePaise)}</span></span>
      </span>
    </div>
  );
});

function ProofKinds({ kinds }: { kinds: BookEntry['proofs'] }) {
  if (!kinds.length) return <span className="text-text-3">—</span>;
  return (
    <span className="inline-flex items-center gap-1 text-text-2" aria-label={kinds.map((k) => PROOF_LABEL[k]).join(', ')}>
      {kinds.map((k, i) => {
        const Icon = PROOF_ICON[k];
        return <Icon key={i} size={15} aria-hidden />;
      })}
    </span>
  );
}

function BooksChip({ s }: { s?: BooksStatus[string] }) {
  if (s?.status === 'posted' && s.dealt) return <Badge tone="ok">In Books</Badge>;
  if (s?.status === 'failed') return <span title={s.error ?? undefined}><Badge tone="bad">Needs fixing</Badge></span>;
  if (s?.status === 'skipped') return <Badge tone="neutral">Skipped</Badge>;
  return <Badge tone="neutral">Not in Books yet</Badge>;
}

// Rows already on screen are not drawn again on every scroll step.
const EntryRow = React.memo(function EntryRow({ wide, r, paidVia, books }: { wide: boolean; r: Extract<Row, { kind: 'entry' }>; paidVia: string; books?: BooksStatus[string] }) {
  const e = r.entry;
  const amount = <span className={cn('num', e.direction === 'in' ? 'text-ok' : 'text-text')}>{inr(e.amountPaise)}</span>;
  return (
    <Link href={`/t/${e.id}`} prefetch={false} className="block border-b border-line hover:bg-surface-2 focus-visible:bg-surface-2">
      {wide ? (
      <div className="grid items-center px-4 py-3 text-sm" style={{ gridTemplateColumns: DESKTOP, gap: 12 }}>
        <span className="num text-text-2">{istTime(e.txnAt)}</span>
        <span className="truncate font-medium">{e.partyName ?? '—'}</span>
        <span className="truncate text-text-2" title={e.narration ?? undefined}>{e.narration ?? '—'}</span>
        <span className="text-right">{e.direction === 'in' ? amount : <span className="text-text-3">—</span>}</span>
        <span className="text-right">{e.direction === 'out' ? amount : <span className="text-text-3">—</span>}</span>
        <span className={cn('truncate', paidVia === 'Not known yet' ? 'text-text-3' : 'text-text-2')}>{paidVia}</span>
        <ProofKinds kinds={e.proofs} />
        <span><TallyBadge chip={e.tally} /></span>
        <span><BooksChip s={books} /></span>
        <span className="num text-right text-text-2">{inr(r.balancePaise)}</span>
      </div>
      ) : (
      <div className="flex min-h-16 flex-col gap-1 px-4 py-3">
        <div className="flex items-baseline justify-between gap-2">
          <span className="truncate font-medium">{e.partyName ?? '—'}</span>
          <span className="shrink-0 font-semibold">{e.direction === 'in' ? '+ ' : '− '}{amount}</span>
        </div>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-text-3">
          <span className="num">{istTime(e.txnAt)}</span>
          <span>· {paidVia}</span>
          <ProofKinds kinds={e.proofs} />
          <TallyBadge chip={e.tally} />
          <BooksChip s={books} />
          <span className="num ml-auto">Bal {inr(r.balancePaise)}</span>
        </div>
        {e.narration ? <div className="truncate text-[12px] text-text-2">{e.narration}</div> : null}
      </div>
      )}
    </Link>
  );
});
