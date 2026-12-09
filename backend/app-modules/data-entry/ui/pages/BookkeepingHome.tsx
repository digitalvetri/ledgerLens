import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Building2, Plus, Search, Settings2 } from 'lucide-react';
import { bookkeepingApi } from '../lib/bookkeeping';

/**
 * /data-entry — module home: every company's books as a card, with one-click shortcuts into
 * the parts used most (ledgers, vouchers, banking, reports). No companies yet → create-first CTA.
 */
type Company = { id: string; name: string; state: string | null; gstin: string | null; books_begin_from: string };

const fmtDate = (iso: string) => {
  const d = new Date(`${iso}T00:00:00`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
};
const initials = (name: string) =>
  name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';

export function BookkeepingHome() {
  const companiesQ = useQuery({ queryKey: ['tally.companies'], queryFn: () => bookkeepingApi.listCompanies() });
  const [q, setQ] = useState('');
  const all = useMemo(() => companiesQ.data?.items ?? [], [companiesQ.data]);
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return t ? all.filter((c) => c.name.toLowerCase().includes(t) || (c.gstin ?? '').toLowerCase().includes(t) || (c.state ?? '').toLowerCase().includes(t)) : all;
  }, [all, q]);
  const withGst = all.filter((c) => c.gstin).length;

  return (
    <div className="max-w-[1200px] mx-auto" data-testid="tally-home">
      <header className="flex flex-wrap items-end justify-between gap-4 mb-6">
        <div>
          <h1 className="font-[family-name:var(--font-head)] text-[28px] font-semibold leading-tight tracking-tight text-ink">Data entry</h1>
          <p className="text-14 text-inkMuted mt-1">
            Double-entry books for every company — ledgers, vouchers, banking, GST and reports.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link
            to="/companies"
            className="inline-flex h-10 items-center gap-2 rounded-full border border-border bg-surface px-4 text-14 font-medium text-ink transition hover:bg-surface-2"
          >
            <Settings2 size={16} aria-hidden /> Manage companies
          </Link>
          <Link
            to="/companies"
            className="inline-flex h-10 items-center gap-1.5 rounded-full bg-[var(--hero-btn)] px-4 text-14 font-semibold text-[var(--hero-btn-fg)] shadow-card transition hover:brightness-110"
          >
            <Plus size={17} strokeWidth={2.25} aria-hidden /> New company
          </Link>
        </div>
      </header>

      {companiesQ.isLoading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {[0, 1, 2].map((i) => <div key={i} className="h-[188px] animate-pulse rounded-[14px] border border-border bg-surface" />)}
        </div>
      ) : all.length === 0 ? (
        <EmptyState />
      ) : (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <label className="relative w-full sm:w-80">
              <span className="sr-only">Search companies</span>
              <Search size={16} aria-hidden className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-inkFaint" />
              <input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search by name, GSTIN or state…"
                className="h-10 w-full rounded-full border border-border bg-surface pl-10 pr-4 text-14 text-ink outline-none transition placeholder:text-inkFaint focus:border-gold"
              />
            </label>
            <div className="flex items-center gap-2 text-13 text-inkFaint">
              <span className="rounded-full bg-surface-2 px-3 py-1"><b className="num font-semibold text-ink">{all.length}</b> {all.length === 1 ? 'company' : 'companies'}</span>
              <span className="rounded-full bg-surface-2 px-3 py-1"><b className="num font-semibold text-ink">{withGst}</b> GST registered</span>
            </div>
          </div>
          {shown.length ? (
            <CompanyGrid companies={shown} />
          ) : (
            <p className="rounded-[14px] border border-dashed border-line-strong p-10 text-center text-14 text-inkFaint">No company matches “{q}”.</p>
          )}
        </>
      )}
    </div>
  );
}

function EmptyState() {
  return (
    <div className="rounded-[16px] border border-border bg-surface px-6 py-14 text-center shadow-card">
      <div className="mx-auto mb-4 grid size-14 place-items-center rounded-2xl bg-gold-tint text-[var(--link)]">
        <Building2 size={26} strokeWidth={1.75} />
      </div>
      <div className="font-[family-name:var(--font-head)] text-[20px] font-semibold text-ink">No companies yet</div>
      <p className="text-14 text-inkMuted mt-2 mb-6 max-w-[440px] mx-auto">
        Data entry works on one company at a time. Create your first company — the primary groups and the current
        financial year are set up for you.
      </p>
      <Link
        to="/companies"
        className="inline-flex h-11 items-center gap-1.5 rounded-full bg-[var(--hero-btn)] px-5 text-14 font-semibold text-[var(--hero-btn-fg)] shadow-card transition hover:brightness-110"
      >
        <Plus size={17} strokeWidth={2.25} /> Create company
      </Link>
    </div>
  );
}

function CompanyGrid({ companies }: { companies: Company[] }) {
  return (
    <div className="ll-stagger grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
      {companies.map((c) => (
        <Link
          key={c.id}
          to={`/companies/${c.id}/masters/ledgers`}
          className="group flex items-center gap-4 rounded-[14px] border border-border bg-surface p-4 shadow-card outline-none transition duration-200 hover:border-line-strong hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-gold"
          data-testid={`tally-company-card-${c.id}`}
        >
          <span
            aria-hidden
            className="grid size-11 shrink-0 place-items-center rounded-full bg-gold-tint font-[family-name:var(--font-head)] text-[15px] font-bold text-[var(--link)]"
          >
            {initials(c.name)}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-15 font-semibold text-ink">{c.name}</span>
            <span className="mt-0.5 block truncate text-13 text-inkFaint">
              {[c.state, c.gstin].filter(Boolean).join(' · ') || 'No state or GSTIN set'}
            </span>
            <span className="mt-0.5 block text-12 text-inkFaint">Books from {fmtDate(c.books_begin_from)}</span>
          </span>
          <ArrowRight size={18} aria-hidden className="shrink-0 text-inkFaint transition group-hover:translate-x-0.5 group-hover:text-[var(--link)]" />
        </Link>
      ))}
    </div>
  );
}
