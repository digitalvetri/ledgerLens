'use client';
import * as React from 'react';
import Link from 'next/link';
import { ArrowRight, Inbox, MessageCircle, ScanLine, Search } from 'lucide-react';
import { RemoveClientButton } from './remove-client';
import { ago } from '../../shared/ui/format';

export interface ClientCard {
  id: string;
  name: string;
  code: string | null;
  groups: number;
  captures: number;
  review: number;
  last_capture: string | null;
}

type Sort = 'active' | 'review' | 'name' | 'recent';
const SORTS: { value: Sort; label: string }[] = [
  { value: 'active', label: 'Most active' },
  { value: 'review', label: 'Needs review' },
  { value: 'recent', label: 'Latest capture' },
  { value: 'name', label: 'A – Z' },
];

/** Freshness of a client's last screenshot: today, this week, older, or never. */
function freshness(at: string | null): { dot: string; label: string } {
  if (!at) return { dot: 'bg-line-strong', label: 'No captures yet' };
  const h = (Date.now() - new Date(at).getTime()) / 36e5;
  if (h < 24) return { dot: 'bg-ok', label: `Active · ${ago(at)}` };
  if (h < 24 * 7) return { dot: 'bg-[var(--brass)]', label: `Last · ${ago(at)}` };
  return { dot: 'bg-text-3', label: `Quiet · ${ago(at)}` };
}

/** Clients as cards: search by name or code, sort, and see each client's month at a glance. */
export function ClientsGrid({
  rows,
  mon,
  canManage,
  layout = 'list',
}: {
  rows: ClientCard[];
  mon: string;
  canManage: boolean;
  layout?: 'list' | 'compact' | 'cards';
}) {
  const [q, setQ] = React.useState('');
  const [sort, setSort] = React.useState<Sort>('active');
  const max = Math.max(1, ...rows.map((r) => r.captures));
  const shown = React.useMemo(() => {
    const t = q.trim().toLowerCase();
    const list = rows.filter(
      (r) => !t || r.name.toLowerCase().includes(t) || (r.code ?? '').toLowerCase().includes(t),
    );
    const by: Record<Sort, (a: ClientCard, b: ClientCard) => number> = {
      active: (a, b) => b.captures - a.captures || a.name.localeCompare(b.name),
      review: (a, b) => b.review - a.review || b.captures - a.captures,
      recent: (a, b) => (b.last_capture ?? '').localeCompare(a.last_capture ?? ''),
      name: (a, b) => a.name.localeCompare(b.name),
    };
    return [...list].sort(by[sort]);
  }, [rows, q, sort]);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <label className="relative min-w-[220px] flex-1 sm:max-w-sm">
          <span className="sr-only">Search clients</span>
          <Search
            size={16}
            aria-hidden
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-3"
          />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search clients by name or code"
            className="h-10 w-full rounded-[var(--radius-sm)] border border-line bg-surface pl-9 pr-3 text-sm outline-none transition focus:border-gold"
          />
        </label>
        <div
          role="radiogroup"
          aria-label="Sort clients"
          className="flex flex-wrap gap-1 rounded-[var(--radius-sm)] border border-line bg-surface p-1"
        >
          {SORTS.map((s) => (
            <button
              key={s.value}
              type="button"
              role="radio"
              aria-checked={sort === s.value}
              onClick={() => setSort(s.value)}
              className={`h-8 rounded-[6px] px-3 text-[13px] font-medium transition ${sort === s.value ? 'bg-gold text-on-brand' : 'text-text-2 hover:bg-surface-2'}`}
            >
              {s.label}
            </button>
          ))}
        </div>
      </div>

      {!shown.length ? (
        <p className="rounded-[var(--radius)] border border-dashed border-line-strong p-8 text-center text-sm text-text-3">
          No client matches “{q}”.
        </p>
      ) : layout === 'list' ? (
        <ListView rows={shown} mon={mon} max={max} canManage={canManage} />
      ) : layout === 'compact' ? (
        <CompactView rows={shown} mon={mon} canManage={canManage} />
      ) : (
        <ul className="ll-stagger grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {shown.map((r) => {
            const f = freshness(r.last_capture);
            return (
              <li
                key={r.id}
                className="group relative flex flex-col rounded-[var(--radius)] border border-line bg-surface shadow-[var(--shadow-card)] transition hover:-translate-y-0.5 hover:border-gold"
              >
                <Link href={`/clients/${r.id}`} className="flex flex-1 flex-col gap-4 p-4">
                  <div className="flex items-start gap-3 pr-8">
                    <span
                      aria-hidden
                      className="grid size-11 shrink-0 place-content-center rounded-[var(--radius-sm)] bg-gold-tint font-[family-name:var(--font-head)] text-[18px] font-bold text-[var(--link)]"
                    >
                      {r.name.charAt(0).toUpperCase()}
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate text-[16px] font-semibold">{r.name}</span>
                      <span className="mt-0.5 flex items-center gap-1.5 text-[12px] text-text-3">
                        <span aria-hidden className={`size-2 rounded-full ${f.dot}`} />
                        {f.label}
                        {r.code ? (
                          <span className="num ml-1 rounded bg-surface-2 px-1.5">{r.code}</span>
                        ) : null}
                      </span>
                    </span>
                  </div>

                  <dl className="grid grid-cols-3 gap-2">
                    <div className="rounded-[var(--radius-sm)] bg-surface-2 px-3 py-2">
                      <dt className="flex items-center gap-1 text-[11px] text-text-3">
                        <ScanLine size={12} aria-hidden /> {mon}
                      </dt>
                      <dd className="num text-[18px] font-semibold">{r.captures.toLocaleString('en-IN')}</dd>
                    </div>
                    <div
                      className={`rounded-[var(--radius-sm)] px-3 py-2 ${r.review ? 'bg-warn-tint' : 'bg-surface-2'}`}
                    >
                      <dt
                        className={`flex items-center gap-1 text-[11px] ${r.review ? 'text-warn' : 'text-text-3'}`}
                      >
                        <Inbox size={12} aria-hidden /> Review
                      </dt>
                      <dd className={`num text-[18px] font-semibold ${r.review ? 'text-warn' : ''}`}>
                        {r.review}
                      </dd>
                    </div>
                    <div className="rounded-[var(--radius-sm)] bg-surface-2 px-3 py-2">
                      <dt className="flex items-center gap-1 text-[11px] text-text-3">
                        <MessageCircle size={12} aria-hidden /> Groups
                      </dt>
                      <dd className="num text-[18px] font-semibold">{r.groups}</dd>
                    </div>
                  </dl>

                  <div className="flex items-center gap-3">
                    <div
                      className="h-1.5 flex-1 overflow-hidden rounded-full bg-line"
                      title={`${r.captures} captures in ${mon}`}
                    >
                      <div
                        className="h-full rounded-full bg-gold"
                        style={{ width: `${(r.captures / max) * 100}%` }}
                      />
                    </div>
                    <span className="inline-flex items-center gap-1 text-[13px] font-medium text-[var(--link)]">
                      Open{' '}
                      <ArrowRight size={14} className="transition group-hover:translate-x-0.5" aria-hidden />
                    </span>
                  </div>
                </Link>
                {canManage ? (
                  <div className="absolute right-2 top-2 opacity-60 transition group-hover:opacity-100 focus-within:opacity-100">
                    <RemoveClientButton id={r.id} name={r.name} groups={r.groups} />
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** Option A: one clean row per client — avatar, name and activity, month bar, review pill, groups, open. */
function ListView({
  rows,
  mon,
  max,
  canManage,
}: {
  rows: ClientCard[];
  mon: string;
  max: number;
  canManage: boolean;
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className="hidden grid-cols-[minmax(0,1.6fr)_minmax(0,1.4fr)_110px_90px_44px] items-center gap-4 px-5 pb-0.5 text-[12px] font-medium text-text-3 md:grid">
        <span>Client</span>
        <span>{mon} captures</span>
        <span>Review</span>
        <span>Groups</span>
        <span />
      </div>
      <ul className="ll-stagger flex flex-col gap-2.5">
        {rows.map((r) => {
          const f = freshness(r.last_capture);
          return (
            <li
              key={r.id}
              className="group relative rounded-[var(--radius)] border border-line bg-surface shadow-[var(--shadow-card)] transition hover:-translate-y-px hover:border-gold"
            >
              <Link
                href={`/clients/${r.id}`}
                className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-4 rounded-[var(--radius)] px-5 py-3.5 md:grid-cols-[minmax(0,1.6fr)_minmax(0,1.4fr)_110px_90px_44px]"
              >
                <span className="flex min-w-0 items-center gap-3">
                  <span
                    aria-hidden
                    className="grid size-10 shrink-0 place-content-center rounded-full bg-gold-tint text-[15px] font-bold text-[var(--link)]"
                  >
                    {r.name.charAt(0).toUpperCase()}
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate text-[15px] font-semibold">{r.name}</span>
                    <span className="flex items-center gap-1.5 text-[12px] text-text-3">
                      <span aria-hidden className={`size-1.5 rounded-full ${f.dot}`} />
                      {f.label}
                    </span>
                  </span>
                </span>
                <span className="hidden items-center gap-3 md:flex">
                  <span className="num w-8 text-right text-[15px] font-semibold">{r.captures}</span>
                  <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-line">
                    <span
                      className="block h-full rounded-full bg-gold"
                      style={{ width: `${(r.captures / max) * 100}%` }}
                    />
                  </span>
                </span>
                <span className="hidden md:block">
                  {r.review ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-warn-tint px-2.5 py-1 text-[12px] font-semibold text-warn">
                      <Inbox size={12} aria-hidden /> {r.review} waiting
                    </span>
                  ) : (
                    <span className="text-[12px] text-text-3">All clear</span>
                  )}
                </span>
                <span className="num hidden text-[14px] text-text-2 md:block">{r.groups}</span>
                <span className="flex items-center justify-end gap-2 md:justify-center">
                  {r.review ? (
                    <span className="num rounded-full bg-warn-tint px-2 py-0.5 text-[12px] font-semibold text-warn md:hidden">
                      {r.review}
                    </span>
                  ) : null}
                  <ArrowRight
                    size={16}
                    aria-hidden
                    className="text-text-3 transition group-hover:translate-x-0.5 group-hover:text-[var(--link)]"
                  />
                </span>
              </Link>
              {canManage ? (
                <div className="absolute right-12 top-1/2 hidden -translate-y-1/2 opacity-0 transition group-hover:opacity-100 focus-within:opacity-100 md:block">
                  <RemoveClientButton id={r.id} name={r.name} groups={r.groups} />
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Option B: small tiles — name, activity, and one line of figures; review shown as a corner badge. */
function CompactView({ rows, mon, canManage }: { rows: ClientCard[]; mon: string; canManage: boolean }) {
  return (
    <ul className="ll-stagger grid gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
      {rows.map((r) => {
        const f = freshness(r.last_capture);
        return (
          <li key={r.id} className="group relative">
            <Link
              href={`/clients/${r.id}`}
              className="flex h-full items-center gap-3 rounded-[var(--radius)] border border-line bg-surface p-3.5 shadow-[var(--shadow-card)] transition hover:border-gold"
            >
              <span
                aria-hidden
                className="grid size-10 shrink-0 place-content-center rounded-full bg-gold-tint text-[15px] font-bold text-[var(--link)]"
              >
                {r.name.charAt(0).toUpperCase()}
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2">
                  <span aria-hidden className={`size-1.5 shrink-0 rounded-full ${f.dot}`} />
                  <span className="truncate text-[15px] font-semibold">{r.name}</span>
                </span>
                <span className="mt-0.5 block truncate text-[12px] text-text-3">
                  <b className="num font-semibold text-text-2">{r.captures}</b> in {mon} · {r.groups} group
                  {r.groups === 1 ? '' : 's'} · {r.last_capture ? ago(r.last_capture) : 'no captures'}
                </span>
              </span>
              {r.review ? (
                <span
                  className="num shrink-0 rounded-full bg-warn-tint px-2.5 py-1 text-[12px] font-semibold text-warn"
                  title={`${r.review} waiting for review`}
                >
                  {r.review} review
                </span>
              ) : null}
            </Link>
            {canManage ? (
              <div className="absolute -right-2 -top-2 opacity-0 transition group-hover:opacity-100 focus-within:opacity-100">
                <div className="rounded-full border border-line bg-surface shadow-[var(--shadow-card)]">
                  <RemoveClientButton id={r.id} name={r.name} groups={r.groups} />
                </div>
              </div>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
