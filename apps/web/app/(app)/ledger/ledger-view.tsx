'use client';
import * as React from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { flexRender, getCoreRowModel, useReactTable, type ColumnDef } from '@tanstack/react-table';
import { useVirtualizer } from '@tanstack/react-virtual';
import { FileDown, Search, SlidersHorizontal } from 'lucide-react';
import { Amount, Badge, Button, Card, EmptyState, Input, MobileCardList, Select, Sheet, Utr, useToast } from '@ledgerlens/ui';
import type { TxnDTO } from '@/lib/data/transactions';
import { PeriodSelect } from '@/components/common/period-select';
import { TxnDetailLoader } from '@/components/txn/detail';
import { RECON_LABEL, REVIEW_LABEL, istShortDate, istTime, reconTone, reviewTone } from '@/components/txn/format';
import { useExport } from '@/components/common/use-export';

const ROW_H = 44;

export function LedgerView(p: { rows: TxnDTO[]; groups: { id: string; name: string }[]; period: string; current: string; group: string; state: string; q: string; queryMs: number; canEdit: boolean; canExport: boolean; presets: string[] }) {
  const router = useRouter();
  const path = usePathname();
  const params = useSearchParams();
  const toast = useToast();
  const [open, setOpen] = React.useState<string | null>(null);
  const [filters, setFilters] = React.useState(false);
  const [q, setQ] = React.useState(p.q);
  const { start: startExport, busy: exporting } = useExport();
  const parentRef = React.useRef<HTMLDivElement>(null);

  const setParam = (k: string, v: string) => {
    const sp = new URLSearchParams(params.toString());
    if (v) sp.set(k, v);
    else sp.delete(k);
    router.push(`${path}?${sp.toString()}`);
  };
  React.useEffect(() => {
    if (q === p.q) return;
    const t = setTimeout(() => setParam('q', q), 300);
    return () => clearTimeout(t);
  }, [q]); // eslint-disable-line react-hooks/exhaustive-deps

  const totals = React.useMemo(() => {
    let inP = 0;
    let outP = 0;
    for (const r of p.rows) {
      if (r.reviewState === 'rejected' || r.reviewState === 'duplicate' || r.amountPaise == null) continue;
      if (r.direction === 'inflow') inP += r.amountPaise;
      else outP += r.amountPaise;
    }
    return { inP, outP };
  }, [p.rows]);

  const columns = React.useMemo<ColumnDef<TxnDTO>[]>(
    () => [
      { id: 'date', header: 'Date', size: 80, cell: ({ row }) => <span className="num">{istShortDate(row.original.txnAt)}</span> },
      { id: 'time', header: 'Time', size: 64, cell: ({ row }) => <span className="num text-text-2">{istTime(row.original.txnAt)}</span> },
      { id: 'amount', header: () => <span className="block text-right">Amount</span>, size: 130, cell: ({ row }) => <Amount className="block text-right" paise={row.original.amountPaise} /> },
      { id: 'utr', header: 'UTR', size: 170, cell: ({ row }) => <Utr value={row.original.utr} /> },
      { id: 'payee', header: 'Payee', size: 180, cell: ({ row }) => <span className="block truncate">{row.original.direction === 'inflow' ? row.original.payerName : row.original.payeeName}</span> },
      { id: 'group', header: 'Group', size: 180, cell: ({ row }) => <span className="block truncate text-text-2">{row.original.groupName}</span> },
      { id: 'review', header: 'Review', size: 120, cell: ({ row }) => <Badge tone={reviewTone(row.original.reviewState)}>{REVIEW_LABEL[row.original.reviewState]}</Badge> },
      { id: 'recon', header: 'Recon', size: 120, cell: ({ row }) => <Badge tone={reconTone(row.original.reconState)}>{RECON_LABEL[row.original.reconState]}</Badge> },
    ],
    [],
  );
  const table = useReactTable({ data: p.rows, columns, getCoreRowModel: getCoreRowModel() });
  const rows = table.getRowModel().rows;
  const virt = useVirtualizer({ count: rows.length, getScrollElement: () => parentRef.current, estimateSize: () => ROW_H, overscan: 12 });
  const template = columns.map((c) => `${c.size}px`).join(' ').replace(/180px/g, 'minmax(140px,1fr)');

  async function exportGroup() {
    if (!p.group) {
      toast({ text: 'Choose a group to export, or use Exports → Download all groups' });
      return;
    }
    await startExport({ scope: 'group', kind: 'xlsx', period: p.period, groupId: p.group });
  }

  const filterControls = (
    <>
      <Select aria-label="Group" className="h-9 w-full text-sm sm:w-64" value={p.group} onChange={(e) => setParam('group', e.target.value)}>
        <option value="">Group: All groups</option>
        {p.groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
      </Select>
      <PeriodSelect value={p.period} current={p.current} />
      <Select aria-label="Review state" className="h-9 w-full text-sm sm:w-40" value={p.state} onChange={(e) => setParam('state', e.target.value)}>
        <option value="">State: All</option>
        {Object.entries(REVIEW_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </Select>
    </>
  );

  return (
    <>
      <div className="flex flex-wrap items-center gap-2 pb-4">
        <h1 className="mr-2 text-2xl font-semibold">Ledger</h1>
        <div className="hidden flex-wrap items-center gap-2 md:flex">{filterControls}</div>
        <div className="relative ml-auto w-full sm:w-56">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-3" aria-hidden />
          <Input aria-label="Search payee, UTR, remarks" placeholder="Search payee, UTR…" className="h-9 w-full pl-8 text-sm" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <Button size="sm" variant="secondary" className="md:hidden" onClick={() => setFilters(true)}>
          <SlidersHorizontal size={14} /> Filters
        </Button>
        {p.canExport ? (
          <Button size="sm" variant="accent" onClick={exportGroup} loading={exporting} className="max-sm:hidden">
            <FileDown size={14} strokeWidth={1.5} /> Export this group (.xlsx)
          </Button>
        ) : null}
      </div>

      {p.rows.length === 0 ? (
        <Card>
          <EmptyState title="No transactions in this view" body="Change the period or filters. New screenshots appear here once they're read and approved." />
        </Card>
      ) : (
        <>
          {/* Desktop/tablet: virtualized table */}
          <Card className="hidden overflow-hidden sm:block">
            <div role="table" aria-rowcount={rows.length} className="min-w-0">
              <div role="row" className="grid border-b border-line bg-surface-2 px-3" style={{ gridTemplateColumns: template }}>
                {table.getHeaderGroups()[0]!.headers.map((h) => (
                  <div role="columnheader" key={h.id} className="micro px-2 py-2.5">
                    {flexRender(h.column.columnDef.header, h.getContext())}
                  </div>
                ))}
              </div>
              <div ref={parentRef} data-testid="ledger-scroll" className="h-[calc(100dvh-260px)] min-h-[360px] overflow-y-auto">
                <div style={{ height: virt.getTotalSize(), position: 'relative' }}>
                  {virt.getVirtualItems().map((vi) => {
                    const r = rows[vi.index]!;
                    return (
                      <div
                        role="row"
                        key={r.id}
                        tabIndex={0}
                        onClick={() => setOpen(r.original.id)}
                        onKeyDown={(e) => e.key === 'Enter' && setOpen(r.original.id)}
                        className="absolute left-0 top-0 grid w-full cursor-pointer items-center border-b border-line px-3 text-sm hover:bg-surface-2"
                        style={{ height: ROW_H, transform: `translateY(${vi.start}px)`, gridTemplateColumns: template }}
                      >
                        {r.getVisibleCells().map((cell) => (
                          <div role="cell" key={cell.id} className="min-w-0 px-2">
                            {flexRender(cell.column.columnDef.cell, cell.getContext())}
                          </div>
                        ))}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line px-4 py-2.5 text-[13px] text-text-2">
              <span><span className="num" data-testid="row-count">{p.rows.length.toLocaleString('en-IN')}</span> rows</span>
              <span>In <Amount paise={totals.inP} /></span>
              <span>Out <Amount paise={totals.outP} /></span>
              <span className="ml-auto text-text-3" data-testid="query-ms">query {p.queryMs} ms</span>
            </div>
          </Card>
          {/* Mobile: stacked cards */}
          <div className="sm:hidden">
            <MobileCardList
              items={p.rows.slice(0, 300)}
              keyOf={(r) => r.id}
              onSelect={(r) => setOpen(r.id)}
              render={(r) => (
                <div className="flex flex-col gap-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="truncate text-sm font-medium">{r.payeeName ?? r.payerName ?? '—'}</span>
                    <Amount className="text-[17px] font-semibold" paise={r.amountPaise} />
                  </div>
                  <div className="flex items-center justify-between gap-2 text-[12px] text-text-3">
                    <span className="num">{istShortDate(r.txnAt)} · {istTime(r.txnAt)} · {r.groupName}</span>
                    <Badge tone={reviewTone(r.reviewState)}>{REVIEW_LABEL[r.reviewState]}</Badge>
                  </div>
                </div>
              )}
            />
            <p className="mt-2 text-center text-[13px] text-text-2">{p.rows.length} rows · In <Amount paise={totals.inP} /> · Out <Amount paise={totals.outP} /></p>
          </div>
        </>
      )}
      <Sheet open={!!open} onOpenChange={(o) => !o && setOpen(null)} title="Transaction" width={560}>
        {open ? <TxnDetailLoader id={open} canEdit={p.canEdit} presets={p.presets} onChanged={() => router.refresh()} /> : null}
      </Sheet>
      <Sheet open={filters} onOpenChange={setFilters} title="Filters">
        <div className="flex flex-col gap-3 p-5">
          {filterControls}
          {p.canExport ? <Button variant="accent" onClick={exportGroup} loading={exporting}>Export this group (.xlsx)</Button> : null}
        </div>
      </Sheet>
    </>
  );
}
