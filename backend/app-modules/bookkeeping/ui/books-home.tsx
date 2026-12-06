'use client';
import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowDown, ArrowUp, BookOpen, ChevronRight, Search } from 'lucide-react';
import { Button, Card, EmptyState, Input, Stat, cn } from '@ledgerlens/ui';
import { PeriodPicker } from '../../shared/ui/period-picker';
import type { PeriodPreset } from '@ledgerlens/core/periods';
import { ago, inr } from '../../shared/ui/format';
import { VirtualRows } from './parts';
import type { BooksHomeRow } from '@ledgerlens/core/books-model';

type SortKey = 'active' | 'name' | 'entries' | 'inPaise' | 'outPaise' | 'missingProof' | 'coverage' | 'lastActivity';
const COLS: { key: Exclude<SortKey, 'active'>; label: string; align?: 'right' }[] = [
  { key: 'name', label: 'Client' },
  { key: 'entries', label: 'Entries', align: 'right' },
  { key: 'inPaise', label: 'Money in', align: 'right' },
  { key: 'outPaise', label: 'Money out', align: 'right' },
  { key: 'missingProof', label: 'Missing proof', align: 'right' },
  { key: 'coverage', label: 'Coverage', align: 'right' },
  { key: 'lastActivity', label: 'Last activity', align: 'right' },
];
const TEMPLATE = 'minmax(200px,1.6fr) 90px minmax(130px,1fr) minmax(130px,1fr) 120px 110px 130px 32px';
const ROW_H = 52;
const pct = (c: number | null) => (c == null ? '—' : `${Math.floor(c * 1000) / 10}%`);
const nf = new Intl.NumberFormat('en-IN');

export interface PeriodHint { from: string; to: string; label: string }
const COPY = {
  ledger: { title: 'Ledger', sub: 'Every day’s money in and money out, company by company. Pick a company to see its day-by-day ledger.' },
  books: { title: 'Bookkeeping', sub: 'Bank book, cash book, statements and the bank check for every company.' },
} as const;

/**
 * Company list shared by Ledger (/ledger) and Bookkeeping (/books); `base` decides where a row leads.
 * `hint`: the period has no entries but older data exists → offer to switch to the latest month with data.
 */
export function BooksHome({ rows, period, base = '/books', hint }: { rows: BooksHomeRow[]; period: { from: string; to: string; preset: PeriodPreset; label: string }; base?: '/ledger' | '/books'; hint?: PeriodHint | null }) {
  const copy = COPY[base === '/ledger' ? 'ledger' : 'books'];
  const router = useRouter();
  const [q, setQ] = React.useState('');
  const [sort, setSort] = React.useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'active', dir: 1 });
  const qs = `from=${period.from}&to=${period.to}`;

  const shown = React.useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = needle ? rows.filter((r) => r.name.toLowerCase().includes(needle)) : rows;
    // Default: clients with work in this period first, then ones with any past activity, then empty ones; A–Z within.
    const rank = (r: BooksHomeRow) => (r.entries > 0 || r.lines > 0 ? 0 : r.lastActivity ? 1 : 2);
    if (sort.key === 'active') return [...list].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
    const val = (r: BooksHomeRow) => (sort.key === 'active' ? 0 : sort.key === 'name' ? r.name.toLowerCase() : sort.key === 'lastActivity' ? (r.lastActivity ?? '') : (r[sort.key] ?? -1));
    return [...list].sort((a, b) => {
      const x = val(a);
      const y = val(b);
      return (x < y ? -1 : x > y ? 1 : 0) * sort.dir || a.name.localeCompare(b.name);
    });
  }, [rows, q, sort]);

  const sum = React.useMemo(() => {
    let inP = 0, outP = 0, n = 0, missing = 0;
    for (const r of rows) {
      inP += r.inPaise;
      outP += r.outPaise;
      n += r.entries;
      missing += r.missingProof;
    }
    return { inP, outP, n, missing };
  }, [rows]);

  const toggle = (key: SortKey) => setSort((s) => (s.key === key ? { key, dir: s.dir === 1 ? -1 : 1 } : { key, dir: key === 'name' ? 1 : -1 }));
  const open = (id: string) => router.push(`${base}/${id}?${qs}`);

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-3 pb-5">
        <div>
          <h1 className="text-[28px] font-semibold leading-[1.2] tracking-tight">{copy.title}</h1>
          <p className="mt-1 text-[14px] text-text-3">{copy.sub}</p>
        </div>
        <PeriodPicker from={period.from} to={period.to} preset={period.preset} label={period.label} />
      </div>

      {hint ? (
        <div role="status" className="mb-4 flex flex-col gap-2 rounded-[var(--radius-sm)] border border-warn/40 bg-warn-tint px-4 py-3 text-sm sm:flex-row sm:items-center">
          <span className="flex-1">No entries in this period — show data from <span className="font-medium">{hint.label}</span>?</span>
          <Button variant="secondary" className="min-h-11 sm:min-h-9" onClick={() => router.push(`${base}?from=${hint.from}&to=${hint.to}`)}>
            Switch to {hint.label}
          </Button>
        </div>
      ) : null}

      <div className="grid grid-cols-2 gap-3 pb-4 lg:grid-cols-4">
        <Stat label="Entries" value={nf.format(sum.n)} sub={period.label} />
        <Stat label="Money in" value={<span className="text-[22px] sm:text-[28px]">{inr(sum.inP)}</span>} sub="All clients" />
        <Stat label="Money out" value={<span className="text-[22px] sm:text-[28px]">{inr(sum.outP)}</span>} sub="All clients" />
        <Stat label="Missing proof" value={nf.format(sum.missing)} sub="Bank lines with no proof yet" />
      </div>

      <div className="flex flex-wrap items-center gap-2 pb-3">
        <div className="relative w-full sm:w-72">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-3" aria-hidden />
          <Input aria-label="Search clients" placeholder="Search clients…" className="h-11 w-full pl-9 text-sm sm:h-10" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <span className="text-[13px] text-text-3">{shown.length === rows.length ? `${nf.format(rows.length)} clients` : `${nf.format(shown.length)} of ${nf.format(rows.length)} clients`}</span>
      </div>

      {rows.length === 0 ? (
        <Card>
          <EmptyState
            icon={<BookOpen size={20} />}
            title="No clients yet"
            body="Books are kept per client. Add a client and link their WhatsApp group — payment screenshots, bills and messages will fill the books."
            action={<Link className="inline-flex h-11 items-center rounded-[var(--radius-sm)] border border-line-strong px-4 text-sm font-medium" href="/clients">Go to Clients</Link>}
          />
        </Card>
      ) : shown.length === 0 ? (
        <Card>
          <EmptyState title="No client matches your search" body="Check the spelling, or clear the search box to see every client." />
        </Card>
      ) : (
        <>
          {/* Desktop / tablet: sortable virtualised table */}
          <Card className="hidden overflow-x-auto md:block">
            <div role="table" aria-label="Books by client" aria-rowcount={shown.length} className="min-w-[900px]">
              <div role="row" className="grid border-b border-line bg-surface-2 px-3" style={{ gridTemplateColumns: TEMPLATE }}>
                {COLS.map((c) => (
                  <div role="columnheader" key={c.key} aria-sort={sort.key === c.key ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'} className={cn('px-2', c.align === 'right' && 'text-right')}>
                    <button type="button" onClick={() => toggle(c.key)} className={cn('micro inline-flex h-10 items-center gap-1 hover:text-text', sort.key === c.key && 'text-text')}>
                      {c.label}
                      {sort.key === c.key ? sort.dir === 1 ? <ArrowUp size={12} aria-hidden /> : <ArrowDown size={12} aria-hidden /> : null}
                    </button>
                  </div>
                ))}
                <div />
              </div>
              <VirtualRows
                items={shown}
                rowHeight={ROW_H}
                keyOf={(r) => r.id}
                testId="books-home-scroll"
                className="max-h-[calc(100dvh-380px)] min-h-[240px]"
                render={(r) => (
                  <div
                    role="row"
                    tabIndex={0}
                    onClick={() => open(r.id)}
                    onKeyDown={(e) => e.key === 'Enter' && open(r.id)}
                    className="grid h-full cursor-pointer items-center border-b border-line px-3 text-sm hover:bg-surface-2"
                    style={{ gridTemplateColumns: TEMPLATE }}
                  >
                    <div role="cell" className="truncate px-2 font-medium">{r.name}</div>
                    <div role="cell" className="num px-2 text-right">{nf.format(r.entries)}</div>
                    <div role="cell" className="num px-2 text-right text-ok">{inr(r.inPaise)}</div>
                    <div role="cell" className="num px-2 text-right">{inr(r.outPaise)}</div>
                    <div role="cell" className="px-2 text-right">
                      {r.lines ? (
                        <Link href={`/recon?client=${r.id}&${qs}`} prefetch={false} onClick={(e) => e.stopPropagation()} className={cn('num underline-offset-2 hover:underline', r.missingProof ? 'font-medium text-bad' : 'text-text-3')}>
                          {nf.format(r.missingProof)}
                        </Link>
                      ) : (
                        <span className="text-text-3" title="No bank statement for this period">—</span>
                      )}
                    </div>
                    <div role="cell" className={cn('num px-2 text-right', r.coverage == null ? 'text-text-3' : r.coverage >= 0.95 ? 'text-ok' : r.coverage < 0.7 ? 'text-bad' : 'text-warn')}>{pct(r.coverage)}</div>
                    <div role="cell" className="px-2 text-right text-[13px] text-text-2">{r.lastActivity ? ago(r.lastActivity) : '—'}</div>
                    <ChevronRight size={16} className="text-text-3" aria-hidden />
                  </div>
                )}
              />
            </div>
          </Card>

          {/* Mobile: stacked cards */}
          <div className="md:hidden">
            <label className="sr-only" htmlFor="books-sort">Sort by</label>
            <select
              id="books-sort"
              className="mb-2 h-11 w-full rounded-[var(--radius-sm)] border border-line bg-surface px-3 text-sm"
              value={`${sort.key}:${sort.dir}`}
              onChange={(e) => {
                const [key, dir] = e.target.value.split(':') as [SortKey, string];
                setSort({ key, dir: dir === '1' ? 1 : -1 });
              }}
            >
              <option value="active:1">Sort: Active clients first</option>
              <option value="name:1">Sort: Client A–Z</option>
              <option value="missingProof:-1">Sort: Most missing proof</option>
              <option value="coverage:1">Sort: Lowest coverage</option>
              <option value="outPaise:-1">Sort: Most money out</option>
              <option value="inPaise:-1">Sort: Most money in</option>
              <option value="lastActivity:-1">Sort: Latest activity</option>
            </select>
            <VirtualRows
              items={shown}
              rowHeight={108}
              keyOf={(r) => r.id}
              className="h-[calc(100dvh-300px)] min-h-[320px] rounded-[var(--radius)] border border-line bg-surface"
              render={(r) => (
                <Link href={`${base}/${r.id}?${qs}`} className="flex h-full flex-col justify-center gap-1.5 border-b border-line px-4 active:bg-surface-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-medium">{r.name}</span>
                    <ChevronRight size={16} className="shrink-0 text-text-3" aria-hidden />
                  </div>
                  <div className="flex items-baseline justify-between gap-2 text-[13px]">
                    <span>In <span className="num text-ok">{inr(r.inPaise)}</span></span>
                    <span>Out <span className="num">{inr(r.outPaise)}</span></span>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-[12px] text-text-3">
                    <span>{nf.format(r.entries)} entries · {r.lastActivity ? ago(r.lastActivity) : 'no activity'}</span>
                    <span className={r.missingProof ? 'font-medium text-bad' : ''}>
                      {r.lines ? `${nf.format(r.missingProof)} missing · ${pct(r.coverage)}` : 'No statement'}
                    </span>
                  </div>
                </Link>
              )}
            />
          </div>
        </>
      )}
    </>
  );
}
