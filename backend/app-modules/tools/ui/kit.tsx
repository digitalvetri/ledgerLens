/**
 * The pieces of the source project's shared UI kit the Tools screens use, copied as they were
 * (modules/workstation/components.tsx: Card, QueryState, Table, Row, Cell, FilterBar, Select;
 * components/StatusRow.tsx: StatusLabel; lib/format.ts: fmtDate / fmtTime / fmtDateTime; lib/ids.ts: PAN / TAN).
 * Colours come from the LedgerLens tokens (theme.css), not hex values.
 */
import { Children, cloneElement, createContext, isValidElement, useContext, type ReactElement, type ReactNode } from 'react';
import type { UseQueryResult } from '@tanstack/react-query';
import type { ApiError } from './http';

export { Modal } from '../../data-entry/ui-auditos/components/Modal';
export { Button } from '../../data-entry/ui-auditos/components/Button';
export { useToast } from '../../data-entry/ui-auditos/components/Toast';

// ── Status chip ───────────────────────────────────────────────────────────
export type StatusVariant = 'ok' | 'pending' | 'attention' | 'problem' | 'awaiting';

const CHIP: Record<StatusVariant, { bg: string; fg: string; dot: string }> = {
  ok: { bg: 'var(--ok-tint)', fg: 'var(--ok)', dot: 'var(--ok)' },
  pending: { bg: 'var(--warn-tint)', fg: 'var(--warn)', dot: 'var(--warn)' },
  attention: { bg: 'var(--warn-tint)', fg: 'var(--warn)', dot: 'var(--warn)' },
  problem: { bg: 'var(--bad-tint)', fg: 'var(--bad)', dot: 'var(--bad)' },
  awaiting: { bg: 'var(--surface-2)', fg: 'var(--text-2)', dot: 'var(--text-3)' },
};

/** Inline status (for use inside a cell): a soft tinted chip with a dot. */
export function StatusLabel({ variant, label, className = '' }: { variant: StatusVariant; label: string; className?: string }) {
  const c = CHIP[variant];
  return (
    <span
      className={`inline-flex items-center gap-2 h-6 px-3 rounded-full text-12 font-medium whitespace-nowrap ${className}`}
      style={{ background: c.bg, color: c.fg }}
    >
      <span className="rounded-full" style={{ background: c.dot, width: 6, height: 6 }} />
      {label}
    </span>
  );
}

// ── Dates (IST) ───────────────────────────────────────────────────────────
const IST = 'Asia/Kolkata';
const DATE = new Intl.DateTimeFormat('en-GB', { timeZone: IST, day: '2-digit', month: 'short', year: 'numeric' });
const TIME = new Intl.DateTimeFormat('en-US', { timeZone: IST, hour: '2-digit', minute: '2-digit', hour12: true });

/** '06 Sep 2026' */
export function fmtDate(input: string | Date): string {
  const d = typeof input === 'string' ? new Date(input) : input;
  return DATE.format(d).replace('Sept', 'Sep');
}
/** '09:32 AM' */
export function fmtTime(input: string | Date): string {
  const d = typeof input === 'string' ? new Date(input) : input;
  return TIME.format(d).replace(/\s?([ap])m/i, ' $1M').replace('am', 'AM').replace('pm', 'PM');
}
/** '06 Sep 2026 · 09:32 AM' */
export function fmtDateTime(input: string | Date): string {
  return `${fmtDate(input)} · ${fmtTime(input)}`;
}

// ── Identifiers ───────────────────────────────────────────────────────────
export const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
export const TAN_RE = /^[A-Z]{4}[0-9]{5}[A-Z]$/;

// ── Card ──────────────────────────────────────────────────────────────────
export function Card({ title, right, children, className = '' }: {
  title?: string; right?: ReactNode; children: ReactNode; className?: string;
}) {
  return (
    <section className={`ws-card bg-white border border-neutral-200 rounded-lg ${className}`}>
      {title ? (
        <div className="ws-card-title h-11 px-5 flex items-center border-b border-neutral-200">
          <span className="text-13 font-semibold text-neutral-900">{title}</span>
          <div className="flex-1" />
          {right}
        </div>
      ) : null}
      {children}
    </section>
  );
}

// ── Query states (loading · empty · error · permission-denied) ────────────
export function QuerySkeleton() {
  return (
    <div className="px-4 py-5 space-y-3" aria-busy="true">
      <span className="sr-only">Loading…</span>
      <div className="h-4 w-1/3 rounded bg-neutral-100" aria-label="Loading" />
      <div className="h-10 rounded-lg bg-neutral-100" aria-label="Loading" />
      <div className="h-10 rounded-lg bg-neutral-100" aria-label="Loading" />
      <div className="h-10 w-5/6 rounded-lg bg-neutral-100" aria-label="Loading" />
    </div>
  );
}

export function QueryState<T>({
  query, empty, children,
}: {
  query: UseQueryResult<T, unknown>;
  empty?: ReactNode;
  children: (data: T) => ReactNode;
}) {
  if (query.isLoading) return <QuerySkeleton />;
  if (query.isError) {
    const err = query.error as ApiError | undefined;
    if (err?.status === 403) {
      return (
        <div className="px-4 py-6">
          <div className="border-l-2 border-amber pl-3">
            <div className="text-13 font-medium text-neutral-900">You do not have access to this</div>
            <p className="text-13 text-neutral-500 mt-1 max-w-[520px]">Ask an owner or admin of your firm to widen your access.</p>
          </div>
        </div>
      );
    }
    return (
      <div className="px-4 py-6">
        <div className="border-l-2 border-red pl-3">
          <div className="text-13 font-medium text-neutral-900">Could not load this</div>
          <p className="text-13 text-neutral-500 mt-1">{err?.message ?? 'Something went wrong.'}</p>
          <button type="button" onClick={() => void query.refetch()} className="mt-2 text-13 text-neutral-700 underline hover:text-neutral-900">
            Try again
          </button>
        </div>
      </div>
    );
  }
  if (query.data === undefined) return <QuerySkeleton />;
  const data = query.data as T;
  const isEmptyList = Array.isArray((data as { items?: unknown[] })?.items) && (data as { items: unknown[] }).items.length === 0;
  if (isEmptyList && empty) return <div className="px-4 py-6 text-13 text-neutral-500">{empty}</div>;
  return <>{children(data)}</>;
}

// ── Table ─────────────────────────────────────────────────────────────────
/** The column headings, published to the Cells beneath them (mobile card view prints them as labels). */
const HeadContext = createContext<string[]>([]);

export function Table({ head, children }: { head: string[]; children: ReactNode }) {
  return (
    <div className="m-cards md:overflow-x-auto">
      <table className="hr-float w-full md:min-w-[720px] border-collapse">
        <thead>
          <tr className="border-b border-neutral-200">
            {head.map((h) => (
              <th key={h} className="h-8 px-3 text-left text-11 uppercase tracking-[0.06em] font-medium text-neutral-500 whitespace-nowrap">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <HeadContext.Provider value={head}>{children}</HeadContext.Provider>
        </tbody>
      </table>
    </div>
  );
}

export function Row({ onClick, children }: { onClick?: () => void; status?: string; children: ReactNode }) {
  const head = useContext(HeadContext);
  const labelled = Children.map(children, (child, i) =>
    isValidElement(child) ? cloneElement(child as ReactElement<{ label?: string }>, { label: head[i] ?? '' }) : child,
  );
  return (
    <tr onClick={onClick} className={'h-10 md:h-10 border-b border-neutral-200 ' + (onClick ? 'cursor-pointer hover:bg-neutral-50' : '')}>
      {labelled}
    </tr>
  );
}

export function Cell({ children, className = '', muted = false, label = '' }: {
  children: ReactNode; className?: string; muted?: boolean;
  /** Injected by Row from the Table head — not set at call sites. */
  label?: string;
}) {
  return (
    <td data-label={label} className={`px-3 text-13 ${muted ? 'text-neutral-500' : 'text-neutral-900'} ${className}`}>
      {children}
    </td>
  );
}

// ── Filters ───────────────────────────────────────────────────────────────
export function FilterBar({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-2 mb-4">{children}</div>;
}

/** A labelled filter select drawn as one 36px pill ("Status  All ▾"). */
export function Select({
  label, value, onChange, options, allLabel = 'All',
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
  allLabel?: string | null;
}) {
  const ownAll = options.some((o) => o.value === '' || o.value === 'all');
  const active = value && value !== 'all' && allLabel !== null;
  return (
    <label className={'inline-flex items-center h-9 max-w-full pl-3 bg-white border rounded-lg transition-colors focus-within:border-primary/60 focus-within:ring-2 focus-within:ring-primary/10 '
      + (active ? 'border-primary/40' : 'border-neutral-200')}>
      <span className="text-12 text-neutral-500 whitespace-nowrap pr-1">{label}</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={'h-full min-w-0 max-w-[220px] pl-1 pr-2 text-13 bg-transparent border-0 rounded-lg focus:outline-none cursor-pointer '
          + (active ? 'text-primary font-medium' : 'text-neutral-900')}
      >
        {allLabel === null || ownAll ? null : <option value="">{allLabel}</option>}
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </label>
  );
}
