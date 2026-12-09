'use client';
import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowDown, ArrowUp, ChevronRight, Search } from 'lucide-react';
import { Card, EmptyState, Input, cn } from '@ledgerlens/ui';
import { ago } from '../../shared/ui/format';
import { VirtualRows } from '../../bookkeeping/ui/parts';
import { RemoveClientButton } from './remove-client';

export interface ClientTableRow {
  id: string;
  name: string;
  code: string | null;
  groups: number;
  captures: number;
  review: number;
  txns: number;
  last_capture: string | null;
}

type SortKey = 'active' | 'name' | 'code' | 'groups' | 'captures' | 'review' | 'txns' | 'last_capture';
const TEMPLATE = 'minmax(200px,1.6fr) 110px 90px 120px 130px 100px 130px 40px 32px';
const ROW_H = 52;
const nf = new Intl.NumberFormat('en-IN');

/** Clients as a sortable table — same look as the Bookkeeping company list. */
export function ClientsTable({ rows, mon, canManage }: { rows: ClientTableRow[]; mon: string; canManage: boolean }) {
  const router = useRouter();
  const [q, setQ] = React.useState('');
  const [sort, setSort] = React.useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'active', dir: 1 });
  const cols: { key: Exclude<SortKey, 'active'>; label: string; align?: 'right' }[] = [
    { key: 'name', label: 'Client' },
    { key: 'code', label: 'Code' },
    { key: 'groups', label: 'Groups', align: 'right' },
    { key: 'captures', label: `${mon} captures`, align: 'right' },
    { key: 'review', label: 'Waiting review', align: 'right' },
    { key: 'txns', label: 'Entries', align: 'right' },
    { key: 'last_capture', label: 'Last capture', align: 'right' },
  ];

  const shown = React.useMemo(() => {
    const t = q.trim().toLowerCase();
    const list = t ? rows.filter((r) => r.name.toLowerCase().includes(t) || (r.code ?? '').toLowerCase().includes(t)) : rows;
    if (sort.key === 'active') {
      // Default: most captures this month first, then most recent activity, then A–Z.
      return [...list].sort((a, b) => b.captures - a.captures || (b.last_capture ?? '').localeCompare(a.last_capture ?? '') || a.name.localeCompare(b.name));
    }
    const k = sort.key;
    const val = (r: ClientTableRow) => (k === 'name' ? r.name.toLowerCase() : k === 'code' ? (r.code ?? '').toLowerCase() : k === 'last_capture' ? (r.last_capture ?? '') : r[k]);
    return [...list].sort((a, b) => {
      const x = val(a);
      const y = val(b);
      return (x < y ? -1 : x > y ? 1 : 0) * sort.dir || a.name.localeCompare(b.name);
    });
  }, [rows, q, sort]);

  const toggle = (key: SortKey) => setSort((s) => (s.key === key ? { key, dir: s.dir === 1 ? -1 : 1 } : { key, dir: key === 'name' || key === 'code' ? 1 : -1 }));
  const open = (id: string) => router.push(`/clients/${id}`);

  return (
    <>
      <div className="flex flex-wrap items-center gap-2 pb-3">
        <div className="relative w-full sm:w-72">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-3" aria-hidden />
          <Input aria-label="Search clients" placeholder="Search clients…" className="h-11 w-full pl-9 text-sm sm:h-10" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <span className="text-[13px] text-text-3">{shown.length === rows.length ? `${nf.format(rows.length)} clients` : `${nf.format(shown.length)} of ${nf.format(rows.length)} clients`}</span>
      </div>

      {shown.length === 0 ? (
        <Card>
          <EmptyState title="No client matches your search" body="Check the spelling, or clear the search box to see every client." />
        </Card>
      ) : (
        <>
          {/* Desktop / tablet: sortable virtualised table */}
          <Card className="hidden overflow-x-auto md:block">
            <div role="table" aria-label="Clients" aria-rowcount={shown.length} className="min-w-[900px]">
              <div role="row" className="grid border-b border-line bg-surface-2 px-3" style={{ gridTemplateColumns: TEMPLATE }}>
                {cols.map((c) => (
                  <div role="columnheader" key={c.key} aria-sort={sort.key === c.key ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'} className={cn('px-2', c.align === 'right' && 'text-right')}>
                    <button type="button" onClick={() => toggle(c.key)} className={cn('micro inline-flex h-10 items-center gap-1 hover:text-text', sort.key === c.key && 'text-text')}>
                      {c.label}
                      {sort.key === c.key ? sort.dir === 1 ? <ArrowUp size={12} aria-hidden /> : <ArrowDown size={12} aria-hidden /> : null}
                    </button>
                  </div>
                ))}
                <div />
                <div />
              </div>
              <VirtualRows
                items={shown}
                rowHeight={ROW_H}
                keyOf={(r) => r.id}
                testId="clients-scroll"
                className="max-h-[calc(100dvh-420px)] min-h-[240px]"
                render={(r) => (
                  <div
                    role="row"
                    tabIndex={0}
                    onClick={() => open(r.id)}
                    onKeyDown={(e) => e.key === 'Enter' && e.target === e.currentTarget && open(r.id)}
                    className="group grid h-full cursor-pointer items-center border-b border-line px-3 text-sm hover:bg-surface-2"
                    style={{ gridTemplateColumns: TEMPLATE }}
                  >
                    <div role="cell" className="truncate px-2 font-medium">{r.name}</div>
                    <div role="cell" className="num truncate px-2 text-[13px] text-text-2">{r.code ?? '—'}</div>
                    <div role="cell" className={cn('num px-2 text-right', !r.groups && 'text-text-3')}>{nf.format(r.groups)}</div>
                    <div role="cell" className={cn('num px-2 text-right', r.captures ? 'text-ok' : 'text-text-3')}>{nf.format(r.captures)}</div>
                    <div role="cell" className="px-2 text-right">
                      {r.review ? (
                        <Link href={`/review?client=${r.id}`} prefetch={false} onClick={(e) => e.stopPropagation()} className="num font-medium text-warn underline-offset-2 hover:underline">
                          {nf.format(r.review)}
                        </Link>
                      ) : (
                        <span className="text-text-3">—</span>
                      )}
                    </div>
                    <div role="cell" className="num px-2 text-right">{nf.format(r.txns)}</div>
                    <div role="cell" className="px-2 text-right text-[13px] text-text-2">{r.last_capture ? ago(r.last_capture) : '—'}</div>
                    <div role="cell" className="flex justify-center opacity-0 transition group-hover:opacity-100 focus-within:opacity-100" onClick={(e) => e.stopPropagation()}>
                      {canManage ? <RemoveClientButton id={r.id} name={r.name} groups={r.groups} /> : null}
                    </div>
                    <ChevronRight size={16} className="text-text-3" aria-hidden />
                  </div>
                )}
              />
            </div>
          </Card>

          {/* Mobile: stacked cards */}
          <div className="md:hidden">
            <VirtualRows
              items={shown}
              rowHeight={88}
              keyOf={(r) => r.id}
              className="h-[calc(100dvh-300px)] min-h-[320px] rounded-[var(--radius)] border border-line bg-surface"
              render={(r) => (
                <Link href={`/clients/${r.id}`} className="flex h-full flex-col justify-center gap-1.5 border-b border-line px-4 active:bg-surface-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-medium">{r.name}</span>
                    <ChevronRight size={16} className="shrink-0 text-text-3" aria-hidden />
                  </div>
                  <div className="flex items-center justify-between gap-2 text-[12px] text-text-3">
                    <span>
                      <span className="num text-ok">{nf.format(r.captures)}</span> in {mon} · {r.groups} group{r.groups === 1 ? '' : 's'} · {r.last_capture ? ago(r.last_capture) : 'no captures'}
                    </span>
                    {r.review ? <span className="font-medium text-warn">{nf.format(r.review)} review</span> : null}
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
