import { useState, type FormEvent, type MouseEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { peekHandoff } from '../lib/books-handoff';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Plus, X, CheckCircle2, Circle, Trash2 } from 'lucide-react';
import { Button } from '../components/Button';
import { useToast } from '../components/Toast';
import { bookkeepingApi, type BookkeepingCompany, type CreateBookkeepingCompanyInput } from '../lib/bookkeeping';
import type { ApiError } from '../lib/api';
import { api } from '../lib/api';

/** The firm's clients for the client picker (AuditOS: workstationApi.listClients). */
const workstationApi = {
  listClients: () => api.get<{ items: { id: string; company_name: string; client_id: string }[] }>('/api/data-entry/clients'),
};
import { istToday } from '../lib/dates';

/**
 * /tally/companies — company list + "New company" modal.
 * Creating a company seeds its own primary groups + first FY on the
 * server; nothing to do on the client after create.
 */
export function BookkeepingCompanies() {
  const toast = useToast();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  // Came from the Ledger page's "Copy to Books" with no Books company for that client: "New company" opens for it,
  // and once created the import page opens with the ledgers and vouchers filled in.
  const [handoff] = useState(() => peekHandoff());
  const [showNew, setShowNew] = useState(() => params.get('new') === '1' && !!handoff);

  const q = useQuery({
    queryKey: ['tally.companies'],
    queryFn: () => bookkeepingApi.listCompanies(),
  });

  return (
    <div className="max-w-[1200px] mx-auto" data-testid="tally-companies">
      <div className="mb-4">
        <Link to="/" className="inline-flex items-center gap-1 text-13 text-neutral-500 hover:text-neutral-900">
          <ArrowLeft size={14} strokeWidth={1.75} /> Books
        </Link>
      </div>

      <header className="flex items-start justify-between gap-4 mb-5">
        <div>
          <h1 className="text-20 font-semibold text-neutral-900">Companies</h1>
          <p className="text-13 text-neutral-500 mt-1">
            Each company keeps its own books. Data never crosses between companies.
          </p>
        </div>
        <Button variant="primary" size="sm" onClick={() => setShowNew(true)}>
          <Plus size={14} strokeWidth={1.75} className="mr-1" /> New company
        </Button>
      </header>

      {q.isLoading ? (
        <div className="bg-white border border-neutral-200 rounded p-6 text-13 text-neutral-500">Loading…</div>
      ) : (q.data?.items ?? []).length === 0 ? (
        <div className="bg-white border border-neutral-200 rounded p-6 text-13 text-neutral-500">
          No companies yet. Click <strong>New company</strong> to add the first one.
        </div>
      ) : (
        <CompaniesTable companies={q.data!.items} openTo={handoff ? 'utilities' : 'masters/ledgers'} />
      )}

      {showNew ? (
        <NewCompanyModal
          initial={handoff ? { name: handoff.clientName, client_id: handoff.clientId } : undefined}
          onClose={() => setShowNew(false)}
          onCreated={(c) => {
            setShowNew(false);
            toast.push('success', `Company "${c.name}" created — 17 primary groups + FY seeded.`);
            if (handoff) navigate(`/companies/${c.id}/utilities`);
          }}
        />
      ) : null}
    </div>
  );
}

function CompaniesTable({ companies, openTo }: { companies: BookkeepingCompany[]; openTo: string }) {
  const navigate = useNavigate();
  // The whole line opens the company, except its own controls (Change, Delete) and while its text is being selected.
  const open = (e: MouseEvent<HTMLElement>, id: string) => {
    if ((e.target as HTMLElement).closest('a, button, input, [data-row-control]') || window.getSelection()?.toString()) return;
    navigate(`/companies/${id}/${openTo}`);
  };
  return (
    <div className="bg-white border border-neutral-200 rounded overflow-hidden">
      <table className="hr-float w-full text-13">
        <thead>
          <tr className="text-left text-11 text-neutral-500 tracking-[0.06em]">
            <th className="px-3 py-2 font-normal">NAME</th>
            <th className="px-3 py-2 font-normal">STATE</th>
            <th className="px-3 py-2 font-normal">GSTIN</th>
            <th className="px-3 py-2 font-normal">BOOKS FROM</th>
            <th className="px-3 py-2 font-normal">STATUS</th>
            <th className="px-3 py-2 font-normal w-16"></th>
          </tr>
        </thead>
        <tbody>
          {companies.map((c) => (
            <tr key={c.id} onClick={(e) => open(e, c.id)} className="cursor-pointer border-t border-neutral-100 hover:bg-neutral-50">
              <td className="px-3 py-2 text-neutral-900 font-medium">{c.name}</td>
              <td className="px-3 py-2 text-neutral-700">{c.state ?? '—'}</td>
              <td className="px-3 py-2 text-neutral-700 font-mono text-12">{c.gstin ?? '—'}</td>
              <td className="px-3 py-2 text-neutral-700 whitespace-nowrap"><BooksFrom id={c.id} name={c.name} from={c.books_begin_from} /></td>
              <td className="px-3 py-2">
                {c.active ? (
                  <span className="inline-flex items-center gap-1 text-12 text-green-700">
                    <CheckCircle2 size={12} strokeWidth={2} /> Active
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 text-12 text-neutral-400">
                    <Circle size={12} strokeWidth={2} /> Inactive
                  </span>
                )}
              </td>
              <td className="px-3 py-2 text-right whitespace-nowrap">
                <Link to={`/companies/${c.id}/${openTo}`} className="text-12 text-gold font-medium">
                  Open →
                </Link>
                <DeleteCompany id={c.id} name={c.name} linked={!!c.client_id} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function NewCompanyModal({ initial, onClose, onCreated }: {
  initial?: { name: string; client_id: string };
  onClose: () => void;
  onCreated: (c: BookkeepingCompany) => void;
}) {
  const qc = useQueryClient();
  const [form, setForm] = useState<CreateBookkeepingCompanyInput>({
    name: '', books_begin_from: istToday().replace(/-\d{2}-\d{2}$/, '-04-01'),
    fy_begin_month: 4, gst_registration_type: 'regular',
    ...(initial ?? {}),
  });
  const [err, setErr] = useState<string | null>(null);
  // Only the clients this person may see — books are opened by the staff
  // assigned to the client (or anyone who sees every client).
  const clients = useQuery({ queryKey: ['clients', 'for-books'], queryFn: () => workstationApi.listClients() });

  const create = useMutation({
    mutationFn: (input: CreateBookkeepingCompanyInput) => bookkeepingApi.createCompany(input),
    onSuccess: async (c) => {
      await qc.invalidateQueries({ queryKey: ['tally.companies'] });
      onCreated(c);
    },
    onError: (e: ApiError) => setErr(e.message),
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    if (!form.name.trim()) { setErr('Company name is required.'); return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(form.books_begin_from)) { setErr('Books begin date must be YYYY-MM-DD.'); return; }
    create.mutate({
      ...form,
      name: form.name.trim(),
      mailing_name: form.mailing_name?.trim() || undefined,
      address: form.address?.trim() || undefined,
      state: form.state?.trim() || undefined,
      pan: form.pan?.trim() || undefined,
      gstin: form.gstin?.trim() || undefined,
      client_id: form.client_id || null,
    });
  }

  const set = (k: keyof CreateBookkeepingCompanyInput, v: string | number | null | undefined) =>
    setForm((f) => ({ ...f, [k]: v }));

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <form onSubmit={submit} className="bg-white rounded shadow-lg w-full max-w-[560px] max-h-[90vh] overflow-y-auto">
        <div className="px-5 py-3 border-b border-neutral-200 flex items-center justify-between sticky top-0 bg-white">
          <h2 className="text-14 font-semibold text-neutral-900">New Data entry company</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="text-neutral-400 hover:text-neutral-700">
            <X size={16} strokeWidth={1.75} />
          </button>
        </div>
        <div className="px-5 py-4 space-y-3">
          <Field label="Client">
            <select
              value={form.client_id ?? ''}
              onChange={(e) => {
                const id = e.target.value || null;
                const c = clients.data?.items.find((x) => x.id === id);
                setForm((f) => ({ ...f, client_id: id, name: f.name || c?.company_name || '' }));
              }}
              className="h-9 w-full px-2 text-13 border border-neutral-300 rounded bg-white focus:outline-none focus:border-gold"
              data-testid="tally-company-client"
            >
              <option value="">— The firm's own books (Admin only) —</option>
              {(clients.data?.items ?? []).map((c) => (
                <option key={c.id} value={c.id}>{c.company_name} · {c.client_id}</option>
              ))}
            </select>
            <span className="text-11 text-neutral-500 mt-1 block">
              The client's assigned staff can open these books.
            </span>
          </Field>
          <Field label="Company name" required>
            <input
              value={form.name}
              onChange={(e) => set('name', e.target.value)}
              className="h-9 w-full px-2 text-13 border border-neutral-300 rounded bg-white focus:outline-none focus:border-gold"
              placeholder="e.g. Kovai Textiles Private Limited"
              data-testid="tally-company-name"
            />
          </Field>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <Field label="Mailing name">
              <input
                value={form.mailing_name ?? ''}
                onChange={(e) => set('mailing_name', e.target.value)}
                className="h-9 w-full px-2 text-13 border border-neutral-300 rounded bg-white focus:outline-none focus:border-gold"
              />
            </Field>
            <Field label="State">
              <input
                value={form.state ?? ''}
                onChange={(e) => set('state', e.target.value)}
                className="h-9 w-full px-2 text-13 border border-neutral-300 rounded bg-white focus:outline-none focus:border-gold"
                placeholder="e.g. Tamil Nadu"
              />
            </Field>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <Field label="PAN">
              <input
                value={form.pan ?? ''}
                onChange={(e) => set('pan', e.target.value)}
                className="h-9 w-full px-2 text-13 border border-neutral-300 rounded bg-white focus:outline-none focus:border-gold font-mono"
                placeholder="ABCDE1234F"
              />
            </Field>
            <Field label="GSTIN">
              <input
                value={form.gstin ?? ''}
                onChange={(e) => set('gstin', e.target.value)}
                className="h-9 w-full px-2 text-13 border border-neutral-300 rounded bg-white focus:outline-none focus:border-gold font-mono"
                placeholder="22ABCDE1234F1Z5"
              />
            </Field>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-[1fr_180px] gap-3">
            <Field label="Books begin from" required>
              <input
                type="date"
                value={form.books_begin_from}
                onChange={(e) => set('books_begin_from', e.target.value)}
                className="h-9 w-full px-2 text-13 border border-neutral-300 rounded bg-white focus:outline-none focus:border-gold"
              />
              <span className="text-11 text-neutral-500 mt-1 block">
                Financial year is derived from this date and the FY begin month.
              </span>
            </Field>
            <Field label="FY begins in">
              <select
                value={form.fy_begin_month ?? 4}
                onChange={(e) => set('fy_begin_month', Number(e.target.value))}
                className="h-9 w-full px-2 text-13 border border-neutral-300 rounded bg-white focus:outline-none focus:border-gold"
              >
                {[1,2,3,4,5,6,7,8,9,10,11,12].map((m) => (
                  <option key={m} value={m}>{new Date(2000, m - 1, 1).toLocaleString('en-IN', { month: 'long' })}</option>
                ))}
              </select>
            </Field>
          </div>
          <Field label="GST registration">
            <select
              value={form.gst_registration_type ?? 'regular'}
              onChange={(e) => set('gst_registration_type', e.target.value as CreateBookkeepingCompanyInput['gst_registration_type'])}
              className="h-9 w-full px-2 text-13 border border-neutral-300 rounded bg-white focus:outline-none focus:border-gold"
            >
              <option value="regular">Regular</option>
              <option value="composition">Composition</option>
              <option value="unregistered">Unregistered</option>
              <option value="sez">SEZ</option>
              <option value="overseas">Overseas</option>
            </select>
          </Field>
          {err ? <div className="text-13 text-danger">{err}</div> : null}
          <p className="text-11 text-neutral-500 pt-1">
            Creating the company seeds 17 primary groups (Capital, Sundry Debtors, Bank Accounts, etc.) and the
            first financial year. Nothing else changes on your account.
          </p>
        </div>
        <div className="px-5 py-3 border-t border-neutral-200 flex justify-end gap-2 sticky bottom-0 bg-white">
          <Button type="button" size="sm" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" size="sm" variant="primary" disabled={create.isPending}>
            {create.isPending ? 'Creating…' : 'Create company'}
          </Button>
        </div>
      </form>
    </div>
  );
}

function Field({ label, required, children }: { label: string; required?: boolean; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="block text-13 font-medium text-neutral-900 mb-1">
        {label} {required ? <span className="text-danger">*</span> : null}
      </span>
      {children}
    </label>
  );
}

/** The day Books begin, and a way to change it (older years that could not be taken in on their own). */
function BooksFrom({ id, name, from }: { id: string; name: string; from: string }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [to, setTo] = useState<string | null>(null);
  const [ask, setAsk] = useState<string | null>(null);
  const close = () => { setTo(null); setAsk(null); };
  const m = useMutation({
    mutationFn: () => bookkeepingApi.updateCompany(id, { books_begin_from: to!, ...(ask ? { confirm_openings: true } : {}) }),
    onSuccess: () => {
      toast.push('success', `${name}: Books now start from ${to}.`);
      void qc.invalidateQueries({ queryKey: ['tally.companies'] });
      close();
    },
    onError: (e: ApiError) => (e.code === 'confirm_openings' ? setAsk(e.message) : toast.push('error', e.message)),
  });
  if (to === null)
    return (
      <>
        {from}
        <button type="button" aria-label={`Change Books start of ${name}`} onClick={() => setTo(from)} className="ml-2 text-12 text-neutral-400 hover:text-neutral-900 hover:underline">Change</button>
      </>
    );
  return (
    <span data-row-control className="inline-flex flex-wrap items-center gap-2 text-12">
      <input type="date" aria-label={`Books start of ${name}`} value={to} onChange={(e) => { setTo(e.target.value); setAsk(null); }} className="border border-neutral-200 rounded px-2 py-1" />
      <button type="button" disabled={m.isPending || !to || to === from} onClick={() => m.mutate()} className="font-medium text-gold hover:underline disabled:opacity-50">{m.isPending ? 'Saving…' : ask ? 'Change anyway' : 'Save'}</button>
      <button type="button" onClick={close} className="text-neutral-500 hover:underline">Cancel</button>
      {ask ? <span className="basis-full whitespace-normal text-red-700">{ask}</span> : null}
    </span>
  );
}

/** Delete a company: asks first (short, so the buttons stay on the screen). */
function DeleteCompany({ id, name, linked }: { id: string; name: string; linked: boolean }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [asking, setAsking] = useState(false);
  const m = useMutation({
    mutationFn: () => bookkeepingApi.deleteCompany(id),
    onSuccess: (r) => {
      toast.push('success', `${name} deleted${r.cleared ? ` with its client's data: ${r.cleared.photos} photos, ${r.cleared.documents} documents, ${r.cleared.statements} statements, ${r.cleared.entries} Ledger entries` : ''}.`);
      void qc.invalidateQueries({ queryKey: ['tally.companies'] });
      setAsking(false);
    },
    onError: (e: ApiError) => toast.push('error', `Could not delete: ${e.message}`),
  });
  if (!asking)
    return (
      <button type="button" aria-label={`Delete ${name}`} title="Delete company" onClick={() => setAsking(true)} className="ml-3 align-middle text-neutral-400 hover:text-red-600">
        <Trash2 size={14} strokeWidth={1.8} />
      </button>
    );
  return (
    <span data-row-control className="ml-3 inline-flex items-center gap-2 text-12">
      <span className="whitespace-nowrap text-red-700">{linked ? 'Delete all data?' : 'Delete?'}</span>
      <button type="button" disabled={m.isPending} onClick={() => m.mutate()} className="font-medium text-red-700 hover:underline">
        {m.isPending ? 'Deleting…' : 'Delete'}
      </button>
      <button type="button" onClick={() => setAsking(false)} className="text-neutral-500 hover:underline">Cancel</button>
    </span>
  );
}
