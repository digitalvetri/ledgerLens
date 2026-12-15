import { useEffect } from 'react';
import { NavLink, Outlet, useParams, Link, useNavigate, useLocation } from 'react-router-dom';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowLeft, LayoutDashboard, FolderTree, FileText, Boxes, Landmark, Receipt,
  ClipboardList, Settings, ShieldCheck, Users, Wrench, TrendingUp, ShoppingCart, Search,
} from 'lucide-react';
import { bookkeepingApi, bookkeepingAccountingApi, INVENTORY_ENABLED } from '../lib/bookkeeping';
import { PeriodProvider, PeriodBar } from '../ui';
import type { LucideIcon } from 'lucide-react';

/**
 * Bookkeeping company workspace — the shell every company screen lives in.
 *
 * It owns the two things every child needs: which company, and which
 * period. The period lives in the URL (?fy=&from=&to=) so a report a
 * user sends to a colleague opens on the same dates.
 */
export function BookkeepingWorkspace() {
  const { companyId = '' } = useParams();
  const companyQ = useQuery({
    queryKey: ['tally.company', companyId],
    enabled: Boolean(companyId),
    queryFn: () => bookkeepingApi.getCompany(companyId),
  });
  const fyQ = useQuery({
    queryKey: ['tally.fys', companyId],
    enabled: Boolean(companyId),
    queryFn: () => bookkeepingApi.listFinancialYears(companyId),
  });

  if (fyQ.isLoading) {
    return <div className="max-w-[1600px] mx-auto text-13 text-neutral-500 p-6">Loading company…</div>;
  }
  // A company that is gone (deleted, or an old link) or not yours: say so, instead of building a period from no
  // financial years (which throws). Capnero addition.
  if (companyQ.isError || fyQ.isError) {
    const message = ((companyQ.error ?? fyQ.error) as Error | null)?.message ?? '';
    return (
      <div className="max-w-[640px] mx-auto p-6" data-testid="tally-workspace-missing">
        <div className="bg-white border border-neutral-200 rounded p-6 text-center">
          <div className="text-14 font-medium text-neutral-900">This company could not be opened</div>
          <p className="text-13 text-neutral-500 mt-1 mb-4">
            {/no such company|not found/i.test(message)
              ? 'It no longer exists — it may have been deleted, or this is an old link.'
              : message || 'Something went wrong while loading it.'}
          </p>
          <Link to="/" className="text-13 text-gold hover:underline">← Back to all companies</Link>
        </div>
      </div>
    );
  }

  return (
    <PeriodProvider financialYears={fyQ.data?.items ?? []}>
      <div className="max-w-[1600px] mx-auto" data-testid="tally-workspace">
        <div className="mb-3 flex items-center gap-3">
          <Link to="/companies" className="inline-flex items-center gap-1 text-13 text-neutral-500 hover:text-neutral-900">
            <ArrowLeft size={14} strokeWidth={1.75} /> Companies
          </Link>
        </div>

        <header className="mb-4 flex items-start justify-between gap-4 flex-wrap">
          <div className="flex items-baseline gap-3 min-w-0">
            <h1 className="text-20 font-semibold text-neutral-900 truncate">{companyQ.data?.name ?? 'Company'}</h1>
            {companyQ.data?.gstin ? <span className="text-11 text-neutral-500 font-mono">{companyQ.data.gstin}</span> : null}
            {companyQ.data && !companyQ.data.active ? (
              <span className="text-10 px-1.5 py-0.5 rounded bg-neutral-100 text-neutral-500 uppercase">Inactive</span>
            ) : null}
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <CompanySearch companyId={companyId} />
            <PeriodBar />
          </div>
        </header>

        <div className="grid grid-cols-1 md:grid-cols-[210px_1fr] gap-4">
          <SecondaryNav companyId={companyId} />
          <main className="min-w-0">
            <Outlet />
          </main>
        </div>
      </div>
    </PeriodProvider>
  );
}

function CompanySearch({ companyId }: { companyId: string }) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  const hitsQ = useQuery({
    queryKey: ['tally.search', companyId, q],
    enabled: q.trim().length >= 2,
    queryFn: () => bookkeepingAccountingApi.search(companyId, q.trim()),
  });
  const hits = (hitsQ.data?.hits ?? []).filter((h) => INVENTORY_ENABLED || h.type !== 'stock_item');

  return (
    <div className="relative">
      <label className="relative block">
        <span className="absolute inset-y-0 left-2 flex items-center text-neutral-400"><Search size={14} strokeWidth={1.75} /></span>
        <input
          type="search"
          value={q}
          onChange={(e) => { setQ(e.target.value); setOpen(true); }}
          onFocus={() => setOpen(true)}
          onBlur={() => window.setTimeout(() => setOpen(false), 150)}
          placeholder="Search ledgers, vouchers, items…"
          className="h-8 w-[260px] pl-7 pr-3 text-12 bg-white border border-neutral-300 rounded focus:outline-none focus:border-gold"
          data-testid="tally-search"
        />
      </label>
      {open && q.trim().length >= 2 ? (
        <div className="absolute right-0 top-9 z-40 w-[340px] max-h-[320px] overflow-y-auto bg-white border border-neutral-200 rounded shadow-lg">
          {hitsQ.isLoading ? (
            <div className="px-3 py-3 text-12 text-neutral-500">Searching…</div>
          ) : hits.length === 0 ? (
            <div className="px-3 py-3 text-12 text-neutral-500">No matches.</div>
          ) : (
            hits.map((h) => (
              <button
                key={`${h.type}-${h.id}`}
                type="button"
                onMouseDown={() => { navigate(h.route); setQ(''); setOpen(false); }}
                className="w-full text-left px-3 py-2 hover:bg-neutral-50 border-b border-neutral-100 last:border-0"
              >
                <div className="text-13 text-neutral-900 truncate">{h.label}</div>
                <div className="text-11 text-neutral-500 truncate">{h.type.replace(/_/g, ' ')}{h.sublabel ? ` · ${h.sublabel}` : ''}</div>
              </button>
            ))
          )}
        </div>
      ) : null}
    </div>
  );
}

interface NavRow { to: string; label: string; icon: LucideIcon; end?: boolean }

function SecondaryNav({ companyId }: { companyId: string }) {
  const base = `/companies/${companyId}`;
  const loc = useLocation();
  const navigate = useNavigate();
  // Each screen opens at the top, so the page doesn't jump to wherever the last screen was scrolled.
  useEffect(() => { window.scrollTo({ top: 0 }); }, [loc.pathname, loc.search]);
  const sections: { heading: string; rows: NavRow[] }[] = [
    {
      heading: 'Overview',
      rows: [{ to: base, label: 'Dashboard', icon: LayoutDashboard, end: true }],
    },
    {
      heading: 'Masters',
      rows: [
        { to: `${base}/masters/groups`, label: 'Groups', icon: FolderTree },
        { to: `${base}/masters/ledgers`, label: 'Ledgers', icon: ClipboardList },
        ...(INVENTORY_ENABLED ? [{ to: `${base}/inventory`, label: 'Inventory', icon: Boxes }] : []),
      ],
    },
    {
      heading: 'Transactions',
      rows: [
        { to: `${base}/vouchers`, label: 'Vouchers', icon: FileText },
        { to: `${base}/sales`, label: 'Sales', icon: TrendingUp },
        { to: `${base}/purchase`, label: 'Purchase', icon: ShoppingCart },
        { to: `${base}/banking`, label: 'Banking', icon: Landmark },
        { to: `${base}/payroll`, label: 'Payroll', icon: Users },
      ],
    },
    {
      heading: 'Statements',
      rows: [
        // Per BOOKKEEPING-REBUILD §5 — the three reports a CA asks for
        // first are direct rows, not one click deeper inside /reports.
        { to: `${base}/reports/trial-balance`, label: 'Trial Balance', icon: Receipt },
        { to: `${base}/reports/profit-and-loss`, label: 'Profit & Loss', icon: Receipt },
        { to: `${base}/reports/balance-sheet`, label: 'Balance Sheet', icon: Receipt },
        // §5 note: "The ageing is the most-used number in the whole
        // module." Receivables + Payables get the same first-class
        // treatment as the three statements above.
        { to: `${base}/reports/outstandings?side=receivable`, label: 'Receivables', icon: Users },
        { to: `${base}/reports/outstandings?side=payable`, label: 'Payables', icon: Users },
        { to: `${base}/reports`, label: 'All reports', icon: Receipt },
        { to: `${base}/gst`, label: 'GST & Tax', icon: Receipt },
        { to: `${base}/audit`, label: 'Audit trail', icon: ShieldCheck },
        // The deliverable the firm actually sends to clients (§6).
        { to: `${base}/client-dashboard`, label: 'Client dashboard', icon: Receipt },
      ],
    },
    {
      heading: 'Administration',
      rows: [
        { to: `${base}/import`, label: 'Excel import', icon: Wrench },
        { to: `${base}/utilities`, label: 'Import / Backup', icon: Wrench },
        { to: `${base}/settings`, label: 'Settings', icon: Settings },
      ],
    },
  ];
  const activeTo = (() => {
    let best: string | null = null;
    for (const r of sections.flatMap((x) => x.rows)) {
      const [path = '', query] = r.to.split('?');
      const onPath = r.end ? loc.pathname === path : loc.pathname === path || loc.pathname.startsWith(path + '/');
      const want = new URLSearchParams(query ?? '');
      const have = new URLSearchParams(loc.search);
      const queryOk = [...want.entries()].every(([k, v]) => have.get(k) === v);
      if (onPath && queryOk && (!best || r.to.length > best.length)) best = r.to;
    }
    return best;
  })();

  return (
    <>
    {/* Phones: one compact picker, so the screen itself starts at the top. */}
    <label className="block md:hidden print:hidden">
      <span className="sr-only">Go to</span>
      <select
        value={activeTo ?? ''}
        onChange={(e) => navigate(e.target.value)}
        className="h-11 w-full rounded border border-neutral-300 bg-white px-3 text-14 font-medium text-neutral-900"
        data-testid="tally-mobile-nav"
      >
        {activeTo ? null : <option value="">Go to…</option>}
        {sections.map((s) => (
          <optgroup key={s.heading} label={s.heading}>
            {s.rows.map((r) => <option key={r.to} value={r.to}>{r.label}</option>)}
          </optgroup>
        ))}
      </select>
    </label>
    <nav aria-label="Company" className="hidden md:block bg-white border border-neutral-200 rounded p-2 h-fit md:sticky md:top-20 md:max-h-[calc(100dvh-6rem)] md:overflow-y-auto print:hidden">
      {/* Exactly one row is highlighted: the most specific match (query included, so Receivables ≠ Payables). */}
      {sections.map((s) => (
        <div key={s.heading} className="mb-2 last:mb-0">
          <div className="text-10 uppercase tracking-[0.08em] text-neutral-400 px-2 py-1">{s.heading}</div>
          <ul className="space-y-0.5">
            {s.rows.map((r) => (
              <li key={r.to}>
                <NavLink
                  to={r.to}
                  end={r.end}
                  className={() =>
                    'flex items-center gap-2 h-8 px-2 rounded text-13 transition-colors ' +
                    (r.to === activeTo ? 'bg-neutral-100 text-neutral-900 font-medium' : 'text-neutral-700 hover:bg-neutral-50')
                  }
                >
                  <r.icon size={14} strokeWidth={1.75} />
                  <span className="flex-1">{r.label}</span>
                </NavLink>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
    </>
  );
}
