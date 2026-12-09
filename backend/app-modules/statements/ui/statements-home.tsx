'use client';
import * as React from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { ChevronRight, Landmark, Upload } from 'lucide-react';
import { Badge, Button, Card, EmptyState, PageHeader, Segmented, Select } from '@ledgerlens/ui';
import { istDate } from '../../shared/ui/format';
import { ACTION_STATUSES, type MonthCell } from '@ledgerlens/core/statement-coverage';
import { CoverageLegend, CoverageStrip, UploadDialog, useStatementLive } from './ui';

export type ClientRow = {
  id: string;
  name: string;
  banks: { id: string; label: string; latest: string | null }[];
  coverage: MonthCell[];
  actions: Record<string, number>;
  reading: number;
};

const ACTION_WORD: Record<string, string> = {
  needs_mapping: 'to map',
  needs_account: 'need an account',
  needs_password: 'locked',
  awaiting_key: 'waiting for key',
  failed: 'failed',
};

function ActionChips({ row }: { row: ClientRow }) {
  const chips = ACTION_STATUSES.filter((s) => row.actions[s]);
  if (!chips.length && !row.reading) return <span className="text-[13px] text-text-3">Nothing to do</span>;
  return (
    <div className="flex flex-wrap gap-1.5">
      {chips.map((s) => (
        <Badge key={s} tone={s === 'failed' ? 'bad' : 'warn'}>
          <span className="num">{row.actions[s]}</span>&nbsp;{ACTION_WORD[s]}
        </Badge>
      ))}
      {row.reading ? <Badge tone="info"><span className="num">{row.reading}</span>&nbsp;reading</Badge> : null}
    </div>
  );
}

function Banks({ row }: { row: ClientRow }) {
  if (!row.banks.length) return <span className="text-[13px] text-text-3">No bank account yet</span>;
  return (
    <ul className="flex flex-col gap-0.5">
      {row.banks.map((b) => (
        <li key={b.id} className="flex min-w-0 items-baseline gap-2 text-[13px]">
          <span className="truncate text-text">{b.label}</span>
          <span className="num shrink-0 text-text-3">{b.latest ? `to ${istDate(b.latest)}` : 'no statement'}</span>
        </li>
      ))}
    </ul>
  );
}

export function StatementsHome({ rows, fy, thisFy, canUpload }: { rows: ClientRow[]; fy: number; thisFy: number; canUpload: boolean }) {
  const router = useRouter();
  const path = usePathname();
  const params = useSearchParams();
  const [upload, setUpload] = React.useState(false);
  // Top bar "Create → Upload bank statement" links here with ?upload=1: open the dialog, then tidy the URL.
  React.useEffect(() => {
    const u = new URL(window.location.href);
    if (u.searchParams.get('upload') !== '1') return;
    setUpload(true);
    u.searchParams.delete('upload');
    window.history.replaceState(null, '', u.pathname + u.search);
  }, []);
  const [filter, setFilter] = React.useState<'all' | 'action' | 'missing'>('all');
  useStatementLive();

  const fyLabel = (y: number) => `FY ${y}-${String(y + 1).slice(2)}`;
  const setFy = (v: string) => {
    const sp = new URLSearchParams(params.toString());
    if (Number(v) === thisFy) sp.delete('fy');
    else sp.set('fy', v);
    router.push(`${path}${sp.size ? `?${sp}` : ''}`);
  };
  const needsAction = (r: ClientRow) => ACTION_STATUSES.some((s) => r.actions[s]);
  const missing = (r: ClientRow) => r.coverage.some((c) => c.state === 'none' || c.state === 'partial');
  const shown = rows.filter((r) => (filter === 'action' ? needsAction(r) : filter === 'missing' ? missing(r) : true));
  const totals = {
    action: rows.filter(needsAction).length,
    missing: rows.filter(missing).length,
  };

  const header = (
    <PageHeader
      title="Statements"
      meta={`${rows.length} client${rows.length === 1 ? '' : 's'} · ${fyLabel(fy)}`}
      actions={
        <>
          <label className="sr-only" htmlFor="fy">Financial year</label>
          <Select id="fy" className="h-11 w-36 text-sm" value={String(fy)} onChange={(e) => setFy(e.target.value)}>
            {Array.from({ length: 4 }, (_, i) => thisFy - i).map((y) => <option key={y} value={y}>{fyLabel(y)}</option>)}
          </Select>
          {canUpload && rows.length ? (
            <Button variant="accent" onClick={() => setUpload(true)}>
              <Upload size={16} strokeWidth={1.75} /> Upload statements
            </Button>
          ) : null}
        </>
      }
    />
  );

  if (!rows.length)
    return (
      <>
        {header}
        <Card>
          <EmptyState
            icon={<Landmark size={22} strokeWidth={1.5} />}
            title="No clients yet"
            body="Add a client and map their WhatsApp group. Bank statements they send in the group land here by themselves."
            action={<Link className="inline-flex h-11 items-center rounded-[var(--radius-sm)] border border-line-strong px-4 text-sm font-medium hover:bg-surface-2" href="/clients">Go to Clients</Link>}
          />
        </Card>
      </>
    );

  return (
    <>
      {header}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <Segmented
          label="Show"
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: `All (${rows.length})` },
            { value: 'action', label: `Needs action (${totals.action})` },
            { value: 'missing', label: `Missing months (${totals.missing})` },
          ]}
        />
        <CoverageLegend />
      </div>

      {!shown.length ? (
        <Card>
          <EmptyState title={filter === 'action' ? 'Nothing needs you' : 'Every month is covered'} body={filter === 'action' ? 'Every statement file has been read.' : `All clients have statements for every month of ${fyLabel(fy)} so far.`} />
        </Card>
      ) : (
        <>
          {/* desktop: one wide row per client */}
          <Card className="hidden overflow-hidden md:block">
            <table className="w-full table-fixed text-sm">
              <thead className="border-b border-line bg-surface-2 text-left">
                <tr>
                  <th className="micro w-[20%] px-4 py-2.5 font-medium">Client</th>
                  <th className="micro w-[26%] px-4 py-2.5 font-medium">Bank accounts · covered up to</th>
                  <th className="micro px-4 py-2.5 font-medium">Coverage {fyLabel(fy)}</th>
                  <th className="micro w-[19%] px-4 py-2.5 font-medium">Needs action</th>
                  <th className="w-10" aria-hidden />
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {shown.map((r) => (
                  <tr key={r.id} className="cursor-pointer align-top hover:bg-surface-2" onClick={() => router.push(`/statements/${r.id}`)}>
                    <td className="px-4 py-3">
                      <Link href={`/statements/${r.id}`} className="font-medium text-text hover:underline" onClick={(e) => e.stopPropagation()}>{r.name}</Link>
                      <div className="text-[12px] text-text-3">{r.banks.length} bank account{r.banks.length === 1 ? '' : 's'}</div>
                    </td>
                    <td className="px-4 py-3"><Banks row={r} /></td>
                    <td className="px-4 py-3"><CoverageStrip cells={r.coverage} /></td>
                    <td className="px-4 py-3"><ActionChips row={r} /></td>
                    <td className="py-3 pr-3 text-text-3"><ChevronRight size={16} aria-hidden /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>

          {/* mobile: stacked cards */}
          <ul className="flex flex-col gap-3 md:hidden">
            {shown.map((r) => (
              <li key={r.id}>
                <Link href={`/statements/${r.id}`} className="block rounded-[var(--radius)] border border-line bg-surface p-4 active:bg-surface-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-medium">{r.name}</span>
                    <ChevronRight size={16} className="shrink-0 text-text-3" aria-hidden />
                  </div>
                  <div className="mt-2"><Banks row={r} /></div>
                  <CoverageStrip cells={r.coverage} className="mt-3" />
                  <div className="mt-3"><ActionChips row={r} /></div>
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
      {canUpload ? <UploadDialog open={upload} onOpenChange={setUpload} clients={rows.map((r) => ({ id: r.id, name: r.name }))} /> : null}
    </>
  );
}
