import { useRef, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { bookkeepingAccountingApi, type Gstr2bMonth, type Gstr2bRow } from '../lib/bookkeeping';
import { DataTable, EmptyState, Money, Panel, Loading, ErrorNote, usePeriod, ReportHeader, StatusPill, downloadText } from '../ui';
import { Button } from '../components/Button';

/**
 * /gst — GST and other statutory reporting.
 *
 * Everything on this screen is PREPARED from posted vouchers. Audit OS
 * has no GSTN or IRP integration, so nothing here is filed, and the
 * screen says so rather than implying otherwise.
 */
type Tab = 'summary' | 'gstr1' | 'gstr2b' | 'gstr3b' | 'exceptions' | 'tds';

export function BookkeepingGst() {
  const { companyId = '' } = useParams();
  const { from, to } = usePeriod();
  const [tab, setTab] = useState<Tab>('summary');

  return (
    <div data-testid="tally-gst">
      <ReportHeader
        title="GST &amp; Tax"
        subtitle={`${from} to ${to} — prepared from posted vouchers`}
      />

      <div className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-12 text-amber-900 mb-3">
        These returns are <strong>prepared</strong> and can be <strong>exported</strong>. Capnero does not connect to the GST portal,
        so nothing here is filed and no ARN or IRN is produced. File on the portal, then record the acknowledgement in your own records.
      </div>

      <div className="flex gap-1 mb-3 flex-wrap print:hidden">
        {([['summary', 'GST summary'], ['gstr1', 'GSTR-1'], ['gstr2b', 'GSTR-2B'], ['gstr3b', 'GSTR-3B'], ['exceptions', 'Exceptions'], ['tds', 'TDS / TCS']] as [Tab, string][]).map(([k, label]) => (
          <button
            key={k} type="button" onClick={() => setTab(k)}
            className={`h-8 px-3 text-12 rounded border ${tab === k ? 'bg-neutral-100 border-neutral-300 text-neutral-900 font-medium' : 'bg-white border-neutral-200 text-neutral-600 hover:bg-neutral-50'}`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'summary' ? <GstSummaryTab companyId={companyId} from={from} to={to} /> : null}
      {tab === 'gstr1' ? <Gstr1Tab companyId={companyId} from={from} to={to} /> : null}
      {tab === 'gstr2b' ? <Gstr2bTab companyId={companyId} from={from} to={to} /> : null}
      {tab === 'gstr3b' ? <Gstr3bTab companyId={companyId} from={from} to={to} /> : null}
      {tab === 'exceptions' ? <ExceptionsTab companyId={companyId} from={from} to={to} /> : null}
      {tab === 'tds' ? <StatutoryTab companyId={companyId} from={from} to={to} /> : null}
    </div>
  );
}

function GstSummaryTab({ companyId, from, to }: { companyId: string; from: string; to: string }) {
  const { companyId: _c } = useParams();
  const q = useQuery({ queryKey: ['tally.gstSummary', companyId, from, to], queryFn: () => bookkeepingAccountingApi.gstSummary(companyId, { from, to }) });
  if (q.isLoading) return <Loading />;
  if (q.isError) return <ErrorNote message={(q.error as Error).message} />;
  const d = q.data!;
  const base = `/companies/${companyId}`;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
        <Box label="Output tax (payable)" paise={d.output.totalPaise} />
        <Box label="Input tax credit" paise={d.input.totalPaise} />
        <Box label={d.net.totalPaise >= 0 ? 'Net GST payable' : 'Net credit carried forward'} paise={Math.abs(d.net.totalPaise)} strong />
      </div>

      <Panel title="Component-wise">
        <DataTable
          minWidth="520px"
          rows={[
            { component: 'CGST', out: d.output.cgstPaise, inp: d.input.cgstPaise, net: d.net.cgstPaise },
            { component: 'SGST', out: d.output.sgstPaise, inp: d.input.sgstPaise, net: d.net.sgstPaise },
            { component: 'IGST', out: d.output.igstPaise, inp: d.input.igstPaise, net: d.net.igstPaise },
            { component: 'Cess', out: d.output.cessPaise, inp: d.input.cessPaise, net: d.net.cessPaise },
          ]}
          rowKey={(r) => r.component}
          columns={[
            { key: 'component', label: 'Component', value: (r) => r.component },
            { key: 'out', label: 'Output', align: 'right', value: (r) => r.out / 100, render: (r) => <Money paise={r.out} /> },
            { key: 'in', label: 'Input', align: 'right', value: (r) => r.inp / 100, render: (r) => <Money paise={r.inp} /> },
            { key: 'net', label: 'Net', align: 'right', value: (r) => r.net / 100, render: (r) => <Money paise={r.net} signed /> },
          ]}
        />
      </Panel>

      <Panel title="Tax ledgers">
        <DataTable
          minWidth="620px"
          rows={d.ledgers}
          rowKey={(r) => r.ledgerId}
          columns={[
            { key: 'ledger', label: 'Ledger', value: (r) => r.ledgerName, render: (r) => <Link to={`${base}/reports/ledger/${r.ledgerId}?from=${from}&to=${to}`} className="text-neutral-900 hover:text-gold">{r.ledgerName}</Link> },
            { key: 'component', label: 'Component', value: (r) => r.component, render: (r) => <span className="uppercase text-11 text-neutral-500">{r.component}</span> },
            { key: 'direction', label: 'Direction', value: (r) => r.direction },
            { key: 'debit', label: 'Debit', align: 'right', value: (r) => r.debitPaise / 100, render: (r) => <Money paise={r.debitPaise} /> },
            { key: 'credit', label: 'Credit', align: 'right', value: (r) => r.creditPaise / 100, render: (r) => <Money paise={r.creditPaise} /> },
          ]}
          empty="No GST ledgers are configured. They are created with every new company under Duties & Taxes."
        />
      </Panel>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
        <Box label="Outward taxable value" paise={d.outwardTaxableValuePaise} />
        <Box label="Inward taxable value" paise={d.inwardTaxableValuePaise} />
      </div>
    </div>
  );
}

function Gstr1Tab({ companyId, from, to }: { companyId: string; from: string; to: string }) {
  const q = useQuery({ queryKey: ['tally.gstr1', companyId, from, to], queryFn: () => bookkeepingAccountingApi.gstr1(companyId, from, to) });
  if (q.isLoading) return <Loading />;
  if (q.isError) return <ErrorNote message={(q.error as Error).message} />;
  const d = q.data! as unknown as {
    status: string;
    totals: { taxableValuePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number; invoiceCount: number };
    b2b: Invoice[]; b2cl: Invoice[]; b2cs: Invoice[]; creditNotes: Invoice[];
    hsn: { hsnCode: string; description: string; uqc: string; qtyMilli: number; rateBp: number; taxableValuePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number }[];
    exceptions: { voucherId: string; voucherNumber: string; issue: string }[];
  };
  const base = `/companies/${companyId}`;
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 flex-wrap">
        <StatusPill status={d.status} />
        <span className="text-12 text-neutral-500">{d.totals.invoiceCount} document(s) · taxable <Money paise={d.totals.taxableValuePaise} /></span>
        <Button size="sm" variant="secondary" onClick={() => downloadText(`gstr1-${from}-to-${to}.json`, JSON.stringify(d, null, 2), 'application/json')}>
          Export JSON
        </Button>
      </div>
      <InvoiceTable title="B2B — registered counterparties" rows={d.b2b} base={base} />
      <InvoiceTable title="B2C large — inter-state, above ₹1 lakh (₹2.5 lakh before Aug 2024)" rows={d.b2cl} base={base} />
      <InvoiceTable title="B2C small" rows={d.b2cs} base={base} />
      <InvoiceTable title="Credit notes" rows={d.creditNotes} base={base} />
      <Panel title="HSN summary">
        <DataTable
          minWidth="720px" rows={d.hsn} rowKey={(r) => `${r.hsnCode}-${r.rateBp}`}
          columns={[
            { key: 'hsn', label: 'HSN', value: (r) => r.hsnCode },
            { key: 'desc', label: 'Description', value: (r) => r.description },
            { key: 'uqc', label: 'UQC', value: (r) => r.uqc },
            { key: 'qty', label: 'Qty', align: 'right', value: (r) => r.qtyMilli / 1000 },
            { key: 'rate', label: 'Rate %', align: 'right', value: (r) => r.rateBp / 100 },
            { key: 'taxable', label: 'Taxable', align: 'right', value: (r) => r.taxableValuePaise / 100, render: (r) => <Money paise={r.taxableValuePaise} /> },
            { key: 'cgst', label: 'CGST', align: 'right', value: (r) => r.cgstPaise / 100, render: (r) => <Money paise={r.cgstPaise} /> },
            { key: 'sgst', label: 'SGST', align: 'right', value: (r) => r.sgstPaise / 100, render: (r) => <Money paise={r.sgstPaise} /> },
            { key: 'igst', label: 'IGST', align: 'right', value: (r) => r.igstPaise / 100, render: (r) => <Money paise={r.igstPaise} /> },
          ]}
          empty="No item lines with an HSN code in this period."
        />
      </Panel>
      {d.exceptions.length ? (
        <Panel title={`Exceptions (${d.exceptions.length})`}>
          <ul className="divide-y divide-neutral-100">
            {d.exceptions.slice(0, 50).map((e, i) => (
              <li key={`${e.voucherId}-${i}`} className="px-3 py-2 text-13 flex justify-between gap-3">
                <span className="text-neutral-700">{e.issue}</span>
                <Link to={`${base}/vouchers/${e.voucherId}`} className="text-gold hover:underline whitespace-nowrap">{e.voucherNumber}</Link>
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}
    </div>
  );
}

interface Invoice {
  voucherId: string; voucherNumber: string; date: string; partyName: string | null; partyGstin: string | null;
  placeOfSupply: string | null; taxableValuePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number; invoiceValuePaise: number;
}

function InvoiceTable({ title, rows, base }: { title: string; rows: Invoice[]; base: string }) {
  return (
    <Panel title={`${title} (${rows.length})`}>
      <DataTable
        minWidth="820px" rows={rows} rowKey={(r) => r.voucherId}
        columns={[
          { key: 'date', label: 'Date', value: (r) => r.date },
          { key: 'no', label: 'No.', value: (r) => r.voucherNumber, render: (r) => <Link to={`${base}/vouchers/${r.voucherId}`} className="text-neutral-900 hover:text-gold">{r.voucherNumber}</Link> },
          { key: 'party', label: 'Party', value: (r) => r.partyName ?? '' },
          { key: 'gstin', label: 'GSTIN', value: (r) => r.partyGstin ?? '', render: (r) => <span className="font-mono text-12">{r.partyGstin ?? '—'}</span> },
          { key: 'pos', label: 'POS', value: (r) => r.placeOfSupply ?? '' },
          { key: 'taxable', label: 'Taxable', align: 'right', value: (r) => r.taxableValuePaise / 100, render: (r) => <Money paise={r.taxableValuePaise} /> },
          { key: 'cgst', label: 'CGST', align: 'right', value: (r) => r.cgstPaise / 100, render: (r) => <Money paise={r.cgstPaise} /> },
          { key: 'sgst', label: 'SGST', align: 'right', value: (r) => r.sgstPaise / 100, render: (r) => <Money paise={r.sgstPaise} /> },
          { key: 'igst', label: 'IGST', align: 'right', value: (r) => r.igstPaise / 100, render: (r) => <Money paise={r.igstPaise} /> },
          { key: 'total', label: 'Total', align: 'right', value: (r) => r.invoiceValuePaise / 100, render: (r) => <Money paise={r.invoiceValuePaise} /> },
        ]}
        empty="Nothing in this section for the period."
      />
    </Panel>
  );
}

const monthName = (m: string) => new Date(`${m}-15T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const ROW_STATE: Record<Gstr2bRow['state'], { label: string; tone: string }> = {
  agrees: { label: 'Matched', tone: 'bg-emerald-50 text-emerald-700' },
  differs: { label: 'Amount differs', tone: 'bg-amber-50 text-amber-700' },
  gstin: { label: 'GSTIN differs', tone: 'bg-amber-50 text-amber-700' },
  missing: { label: 'Not in Ledger', tone: 'bg-red-50 text-red-700' },
};

/** The documents API (outside Books): its errors come as { error: "…" }. */
async function documentsCall(path: string, init: RequestInit) {
  const res = await fetch(path, { credentials: 'include', ...init });
  if (res.ok) return;
  const body = (await res.json().catch(() => null)) as { error?: string | { message?: string } } | null;
  throw new Error((typeof body?.error === 'string' ? body.error : body?.error?.message) ?? 'That did not work. Try again.');
}

/** The GSTR-2B downloaded from the GST portal and uploaded here (or in the client's Documents), checked against the purchase and expense bills. */
function Gstr2bTab({ companyId, from, to }: { companyId: string; from: string; to: string }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState('');
  const [problem, setProblem] = useState('');
  const q = useQuery({
    queryKey: ['tally.gstr2b', companyId, from, to],
    queryFn: () => bookkeepingAccountingApi.gstr2b(companyId, from, to),
    refetchInterval: (query) => (query.state.data?.waiting.some((w) => w.state === 'reading') ? 3000 : false),
  });
  if (q.isLoading) return <Loading />;
  if (q.isError) return <ErrorNote message={(q.error as Error).message} />;
  const d = q.data!;
  if (!d.client_id) return <EmptyState title="This company is not linked to a client" hint="A GSTR-2B is kept with the client's documents. Link this company to a client to upload one." />;

  const run = async (what: string, fn: () => Promise<void>) => {
    setBusy(what); setProblem('');
    try { await fn(); await q.refetch(); } catch (e) { setProblem((e as Error).message); } finally { setBusy(''); }
  };
  const upload = (file: File) => run('upload', () => {
    const fd = new FormData();
    fd.append('files', file);
    fd.append('description', 'GSTR-2B');
    return documentsCall(`/api/clients/${d.client_id}/documents`, { method: 'POST', body: fd });
  });
  // Naming its type again checks it with the Ledger as it is now; the file itself is not read again.
  const check = (id: string, docType: string | null) => run(id, async () => {
    await documentsCall(`/api/documents/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ docType: docType ?? 'gst_2b' }) });
    await new Promise((r) => setTimeout(r, 2500));
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3 flex-wrap print:hidden">
        <Button size="sm" disabled={busy === 'upload'} onClick={() => input.current?.click()}>{busy === 'upload' ? 'Uploading…' : 'Upload GSTR-2B'}</Button>
        <input ref={input} type="file" hidden aria-label="GSTR-2B file" accept=".json,.xlsx,.xls,.csv,.pdf,.zip" onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); e.target.value = ''; }} />
        <span className="text-12 text-neutral-500">Download it from the GST portal: Returns Dashboard → GSTR-2B. The JSON file is the most exact.</span>
      </div>
      {problem ? <ErrorNote message={problem} /> : null}
      {d.waiting.map((w) => (
        <div key={w.document_id} className="bg-white border border-neutral-200 rounded px-3 py-2 text-12 text-neutral-600 flex items-center justify-between gap-3">
          <span><span className="font-medium text-neutral-900">{w.file_name}</span> — {w.state === 'reading' ? 'being read…' : w.note || 'not checked yet'}</span>
          {w.state === 'not_checked' ? <Button size="sm" variant="secondary" disabled={busy === w.document_id} onClick={() => void check(w.document_id, w.doc_type)}>{busy === w.document_id ? 'Checking…' : 'Check with Ledger'}</Button> : null}
        </div>
      ))}
      {d.months.map((m) => <Gstr2bMonthView key={m.document_id} m={m} busy={busy === m.document_id} onCheck={() => void check(m.document_id, m.doc_type)} />)}
      {!d.months.length ? <EmptyState title="No GSTR-2B for this period" hint="Upload the GSTR-2B of a month in this period to check it against the bills in the Ledger." /> : null}
    </div>
  );
}

function Gstr2bMonthView({ m, busy, onCheck }: { m: Gstr2bMonth; busy: boolean; onCheck: () => void }) {
  const n = (s: Gstr2bRow['state']) => m.rows.filter((r) => r.state === s).length;
  const counts = [`${n('agrees')} of ${m.rows.length} matched`, n('differs') ? `${n('differs')} with a different amount` : '', n('gstin') ? `${n('gstin')} with a different GSTIN` : '', n('missing') ? `${n('missing')} not in the Ledger` : ''].filter(Boolean).join(' · ');
  const amount = (p: number | null) => (p == null ? '—' : <Money paise={p} signed />);
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-1 md:grid-cols-4 gap-2">
        <Box label="Credit available in GSTR-2B" paise={m.available_paise} strong />
        <Box label="Input credit in Books, same month" paise={m.books_itc_paise} />
        <Box label="Not available (do not claim)" paise={m.not_available_paise} />
        <Box label="Reverse charge" paise={m.reverse_charge_paise} />
      </div>
      <Panel
        title={`GSTR-2B — ${monthName(m.month)}`}
        actions={<Button size="sm" variant="secondary" disabled={busy} onClick={onCheck}>{busy ? 'Checking…' : 'Check again'}</Button>}
      >
        <p className="px-3 pt-2 text-12 text-neutral-500">{counts} · from {m.file_name}</p>
        <DataTable
          minWidth="980px"
          rows={m.rows}
          rowKey={(r, i) => `${r.gstin}-${r.no}-${i}`}
          empty="This GSTR-2B lists no invoices."
          columns={[
            { key: 'party', label: 'Supplier', value: (r) => r.party, render: (r) => <div><div className="text-neutral-900">{r.party || '—'}</div><div className="text-11 text-neutral-500">{r.gstin}</div></div> },
            { key: 'no', label: 'Invoice', value: (r) => r.no, render: (r) => <span>{r.no || '—'}{r.note ? <span className="text-11 text-neutral-500"> (credit note)</span> : null}</span> },
            { key: 'date', label: 'Date', value: (r) => r.date ?? '', render: (r) => (r.date ? r.date.split('-').reverse().join('/') : '—') },
            { key: 'taxable', label: 'Taxable', align: 'right', render: (r) => amount(r.taxablePaise) },
            { key: 'tax', label: 'GST', align: 'right', render: (r) => amount(r.taxPaise) },
            { key: 'total', label: 'In 2B', align: 'right', render: (r) => amount(r.totalPaise) },
            { key: 'books', label: 'In Ledger', align: 'right', render: (r) => amount(r.ledgerPaise) },
            { key: 'itc', label: 'Credit', render: (r) => (r.onHold ? 'On hold' : r.reverseCharge ? 'Reverse charge' : r.itc === 'no' ? 'Not available' : 'Available') },
            { key: 'state', label: 'Check', render: (r) => <span className={`text-11 px-1.5 py-0.5 rounded font-medium whitespace-nowrap ${ROW_STATE[r.state].tone}`}>{ROW_STATE[r.state].label}</span> },
          ]}
        />
      </Panel>
      {m.not_in_2b.length ? (
        <Panel title={`In the Ledger but not in GSTR-2B (${m.not_in_2b.length})`}>
          <p className="px-3 pt-2 text-12 text-neutral-500">No credit can be claimed on these until the supplier files them.</p>
          <ul className="p-3 space-y-1 text-13">{m.not_in_2b.map((x, i) => <li key={i}>{x}</li>)}</ul>
        </Panel>
      ) : null}
    </div>
  );
}

function Gstr3bTab({ companyId, from, to }: { companyId: string; from: string; to: string }) {
  const q = useQuery({ queryKey: ['tally.gstr3b', companyId, from, to], queryFn: () => bookkeepingAccountingApi.gstr3b(companyId, from, to) });
  if (q.isLoading) return <Loading />;
  if (q.isError) return <ErrorNote message={(q.error as Error).message} />;
  const d = q.data! as unknown as {
    status: string;
    outwardTaxableSupplies: { taxableValuePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number; cessPaise: number };
    itcAvailable: { cgstPaise: number; sgstPaise: number; igstPaise: number; cessPaise: number; totalPaise: number };
    netPayable: { cgstPaise: number; sgstPaise: number; igstPaise: number; totalPaise: number };
    reverseCharge: { taxableValuePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number; totalPaise: number; paidPaise: number };
    itcNotAvailable: { onHold: { totalPaise: number }; reverseChargeUnpaid: { totalPaise: number } };
    totalCashPayablePaise: number;
    inwardSupplies: { taxableValuePaise: number };
    note: string;
  };
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <StatusPill status={d.status} />
        <Button size="sm" variant="secondary" onClick={() => downloadText(`gstr3b-${from}-to-${to}.json`, JSON.stringify(d, null, 2), 'application/json')}>Export JSON</Button>
      </div>
      <Panel title="3.1(a) Outward taxable supplies">
        <dl className="p-3 space-y-1 text-13">
          <Line label="Taxable value" paise={d.outwardTaxableSupplies.taxableValuePaise} />
          <Line label="CGST" paise={d.outwardTaxableSupplies.cgstPaise} />
          <Line label="SGST" paise={d.outwardTaxableSupplies.sgstPaise} />
          <Line label="IGST" paise={d.outwardTaxableSupplies.igstPaise} />
        </dl>
      </Panel>
      {d.reverseCharge.totalPaise ? (
        <Panel title="3.1(d) Inward supplies liable to reverse charge">
          <dl className="p-3 space-y-1 text-13">
            <Line label="Taxable value" paise={d.reverseCharge.taxableValuePaise} />
            <Line label="CGST" paise={d.reverseCharge.cgstPaise} />
            <Line label="SGST" paise={d.reverseCharge.sgstPaise} />
            <Line label="IGST" paise={d.reverseCharge.igstPaise} />
            <Line label="Already paid" paise={d.reverseCharge.paidPaise} />
          </dl>
        </Panel>
      ) : null}
      <Panel title={d.reverseCharge.totalPaise ? '4(A) ITC available' : '4(A)(5) ITC available — all other ITC'}>
        <dl className="p-3 space-y-1 text-13">
          <Line label="CGST" paise={d.itcAvailable.cgstPaise} />
          <Line label="SGST" paise={d.itcAvailable.sgstPaise} />
          <Line label="IGST" paise={d.itcAvailable.igstPaise} />
          <Line label="Total ITC" paise={d.itcAvailable.totalPaise} bold />
          {d.itcNotAvailable.onHold.totalPaise ? <Line label="On hold (not claimed)" paise={d.itcNotAvailable.onHold.totalPaise} /> : null}
          {d.itcNotAvailable.reverseChargeUnpaid.totalPaise ? <Line label="Reverse charge, tax not yet paid (not claimed)" paise={d.itcNotAvailable.reverseChargeUnpaid.totalPaise} /> : null}
        </dl>
      </Panel>
      <Panel title="Net tax payable">
        <dl className="p-3 space-y-1 text-13">
          <Line label="CGST" paise={d.netPayable.cgstPaise} />
          <Line label="SGST" paise={d.netPayable.sgstPaise} />
          <Line label="IGST" paise={d.netPayable.igstPaise} />
          <Line label="Total" paise={d.netPayable.totalPaise} bold />
          {d.reverseCharge.totalPaise ? <Line label="With reverse charge, in cash" paise={d.totalCashPayablePaise} bold /> : null}
        </dl>
        <p className="px-3 pb-3 text-11 text-neutral-500">{d.note}</p>
      </Panel>
    </div>
  );
}

function ExceptionsTab({ companyId, from, to }: { companyId: string; from: string; to: string }) {
  const q = useQuery({ queryKey: ['tally.gstExceptions', companyId, from, to], queryFn: () => bookkeepingAccountingApi.gstExceptions(companyId, from, to) });
  if (q.isLoading) return <Loading />;
  if (q.isError) return <ErrorNote message={(q.error as Error).message} />;
  const base = `/companies/${companyId}`;
  const d = q.data!;
  if (!d.total) return <Panel><div className="px-3 py-6 text-13 text-emerald-700">No GST exceptions in this period.</div></Panel>;
  return (
    <div className="space-y-3">
      {d.groups.map((g) => (
        <Panel key={g.issue} title={`${g.issue} (${g.vouchers.length})`}>
          <div className="p-3 flex flex-wrap gap-2">
            {g.vouchers.map((v) => (
              <Link key={v.voucher_id} to={`${base}/vouchers/${v.voucher_id}`} className="text-12 px-2 py-1 border border-neutral-200 rounded hover:border-gold">{v.voucher_number}</Link>
            ))}
          </div>
        </Panel>
      ))}
    </div>
  );
}

function StatutoryTab({ companyId, from, to }: { companyId: string; from: string; to: string }) {
  const [taxType, setTaxType] = useState<'tds' | 'tcs'>('tds');
  const q = useQuery({ queryKey: ['tally.statutory', companyId, taxType, from, to], queryFn: () => bookkeepingAccountingApi.statutorySummary(companyId, taxType, { from, to }) });
  const ratesQ = useQuery({ queryKey: ['tally.taxRates', companyId, taxType], queryFn: () => bookkeepingAccountingApi.listTaxRates(companyId, taxType) });
  return (
    <div className="space-y-4">
      <div className="flex gap-1">
        {(['tds', 'tcs'] as const).map((t) => (
          <button key={t} type="button" onClick={() => setTaxType(t)} className={`h-7 px-3 text-12 rounded border ${taxType === t ? 'bg-neutral-100 border-neutral-300 font-medium' : 'bg-white border-neutral-200'}`}>{t.toUpperCase()}</button>
        ))}
      </div>
      {q.isLoading ? <Loading /> : q.data ? (
        <>
          <Panel title={`${taxType.toUpperCase()} position`}>
            <DataTable
              minWidth="560px" rows={q.data.rows} rowKey={(r) => r.ledger_id}
              columns={[
                { key: 'ledger', label: 'Ledger', value: (r) => r.ledger_name },
                { key: 'section', label: 'Section', value: (r) => r.section ?? '' },
                { key: 'deducted', label: 'Deducted', align: 'right', value: (r) => r.deducted_paise / 100, render: (r) => <Money paise={r.deducted_paise} /> },
                { key: 'paid', label: 'Paid', align: 'right', value: (r) => r.paid_paise / 100, render: (r) => <Money paise={r.paid_paise} /> },
                { key: 'payable', label: 'Payable', align: 'right', value: (r) => r.payable_paise / 100, render: (r) => <Money paise={r.payable_paise} /> },
                { key: 'receivable', label: 'Receivable', align: 'right', value: (r) => r.receivable_paise / 100, render: (r) => <Money paise={r.receivable_paise} /> },
              ]}
              empty={q.data.note}
            />
          </Panel>
          <Panel title="Configured rates">
            <DataTable
              minWidth="520px" rows={ratesQ.data?.items ?? []} rowKey={(r) => r.id}
              columns={[
                { key: 'name', label: 'Name', value: (r) => r.name },
                { key: 'section', label: 'Section', value: (r) => r.section ?? '' },
                { key: 'rate', label: 'Rate %', align: 'right', value: (r) => r.rate_pct },
                { key: 'threshold', label: 'Threshold', align: 'right', value: (r) => (r.threshold_paise ?? 0) / 100, render: (r) => (r.threshold_paise ? <Money paise={r.threshold_paise} /> : <span className="text-neutral-400">—</span>) },
                { key: 'from', label: 'Effective from', value: (r) => r.effective_from ?? '' },
              ]}
              empty="No rates configured. Rates are data, not code — add them here and the reports use them."
            />
          </Panel>
          <p className="text-11 text-neutral-500">{q.data.note}</p>
        </>
      ) : null}
    </div>
  );
}

function Box({ label, paise, strong }: { label: string; paise: number; strong?: boolean }) {
  return (
    <div className={`bg-white border rounded p-3 ${strong ? 'border-gold' : 'border-neutral-200'}`}>
      <div className="text-11 text-neutral-500">{label}</div>
      <div className="text-16 font-semibold text-neutral-900 mt-0.5"><Money paise={paise} /></div>
    </div>
  );
}

function Line({ label, paise, bold }: { label: string; paise: number; bold?: boolean }) {
  return (
    <div className="flex justify-between">
      <dt className={bold ? 'font-medium text-neutral-900' : 'text-neutral-600'}>{label}</dt>
      <dd><Money paise={paise} bold={bold} /></dd>
    </div>
  );
}
