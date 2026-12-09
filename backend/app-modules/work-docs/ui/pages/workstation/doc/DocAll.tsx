import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Search } from 'lucide-react';
import { docType } from '../../../modules/workstation/docs/registry';
import { docsApi } from '../../../modules/workstation/docs/api';
import { quotationsApi } from '../../../modules/workstation/quotations/api';
import { engagementApi } from '../../../modules/workstation/engagement/api';
import { fmtLong } from '../../../modules/workstation/docs/model';

interface Row { key: string; kind: string; code: string; title: string; party: string; date: string; status: string; to: string }

const KINDS = ['All', 'Documents', 'Quotations', 'Engagement letters'] as const;

/** /documents/all — every document created in Document formats: statutory documents, quotations and engagement letters. */
export function DocAllPage() {
  const docs = useQuery({ queryKey: ['docs.all.docs'], queryFn: () => docsApi.list({ limit: 500 }) });
  const quotes = useQuery({ queryKey: ['docs.all.quotations'], queryFn: () => quotationsApi.list({ limit: 500 } as Parameters<typeof quotationsApi.list>[0]) });
  const letters = useQuery({ queryKey: ['docs.all.engagement'], queryFn: () => engagementApi.list({ limit: 500 }) });
  const [kind, setKind] = useState<(typeof KINDS)[number]>('All');
  const [q, setQ] = useState('');

  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [];
    for (const d of docs.data?.items ?? []) out.push({ key: `d${d.id}`, kind: 'Documents', code: d.doc_code, title: d.title || docType(d.doc_type)?.name || d.doc_type, party: d.party_name ?? '', date: d.doc_date, status: d.status, to: `/documents/${d.id}/edit` });
    for (const x of quotes.data?.items ?? []) out.push({ key: `q${x.id}`, kind: 'Quotations', code: x.quotation_code, title: x.subject || 'Quotation', party: x.party_name ?? '', date: x.quote_date, status: x.status, to: `/documents/quotations/${x.id}` });
    for (const x of letters.data?.items ?? []) out.push({ key: `e${x.id}`, kind: 'Engagement letters', code: x.letter_code, title: x.subject || 'Engagement letter', party: x.party_name ?? '', date: x.letter_date, status: x.status, to: `/documents/engagement/${x.id}/edit` });
    const needle = q.trim().toLowerCase();
    return out
      .filter((r) => (kind === 'All' || r.kind === kind) && (!needle || `${r.code} ${r.title} ${r.party}`.toLowerCase().includes(needle)))
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  }, [docs.data, quotes.data, letters.data, kind, q]);

  const loading = docs.isLoading || quotes.isLoading || letters.isLoading;
  const failed = docs.error || quotes.error || letters.error;

  return (
    <div>
      <header className="flex items-start gap-3 flex-wrap mb-4">
        <div className="min-w-0">
          <Link to="/documents" className="text-12 text-neutral-500 inline-flex items-center gap-1 hover:text-neutral-900">
            <ArrowLeft size={12} /> Document formats
          </Link>
          <h1 className="text-20 font-semibold text-neutral-900 mt-0.5">Documents</h1>
          <p className="text-13 text-neutral-500 mt-1">Everything created here — documents, quotations and engagement letters.</p>
        </div>
        <div className="flex-1" />
        <label className="relative block w-full md:w-[260px]">
          <span className="absolute inset-y-0 left-3 flex items-center text-neutral-400"><Search size={14} strokeWidth={1.75} /></span>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search documents..." aria-label="Search documents"
            className="h-9 w-full pl-8 pr-3 text-13 rounded-lg border border-neutral-200 bg-white" />
        </label>
      </header>

      <div className="flex gap-1.5 mb-3 flex-wrap" role="tablist">
        {KINDS.map((k) => (
          <button key={k} type="button" role="tab" aria-selected={kind === k} onClick={() => setKind(k)}
            className={`h-8 px-3 text-12 rounded-full border ${kind === k ? 'border-neutral-900 bg-neutral-900 text-white' : 'border-neutral-200 bg-white text-neutral-700 hover:bg-neutral-50'}`}>
            {k}
          </button>
        ))}
      </div>

      {failed ? (
        <p className="text-13 text-danger">Could not load the documents. Try again.</p>
      ) : loading ? (
        <p className="text-13 text-neutral-500">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="text-13 text-neutral-500">Nothing created yet.</p>
      ) : (
        <ul className="border border-neutral-200 rounded divide-y divide-neutral-200 bg-white">
          {rows.map((r) => (
            <li key={r.key}>
              <Link to={r.to} className="flex items-center gap-3 px-3 py-2 hover:bg-neutral-50">
                <span className="text-12 text-neutral-500 tabular-nums w-32 shrink-0 truncate">{r.code}</span>
                <span className="flex-1 min-w-0 text-13 text-neutral-900 truncate">{r.title}</span>
                <span className="text-12 text-neutral-500 truncate hidden md:block w-40">{r.party}</span>
                <span className="text-11 text-neutral-500 w-28 shrink-0 hidden sm:block">{r.kind}</span>
                <span className="text-12 text-neutral-500 w-28 shrink-0 text-right">{r.date ? fmtLong(r.date) : ''}</span>
                <span className="text-11 uppercase tracking-[0.06em] text-neutral-500 w-20 shrink-0 text-right">{r.status}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
