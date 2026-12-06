import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '../components/Button';
import { useToast } from '../components/Toast';
import { CaptureFile, CaptureWarnings, SOURCE_LABEL } from '../components/CapturePreview';
import { dataEntryCaptureApi, type CaptureItem, type CaptureState } from '../lib/bookkeeping';
import type { ApiError } from '../lib/api';
import { DataTable, ErrorNote, Loading, Money, Panel, ReportHeader, type Column } from '../ui';

/**
 * /companies/:companyId/screenshots — LedgerLens addition (not in AuditOS).
 *
 * What the client sent — UPI screenshots, bills, WhatsApp payment messages — as LedgerLens read it, waiting to
 * be entered in these books. "Make voucher" opens the voucher form already filled in; nothing reaches the books
 * until a person posts it. Waiting → Done once posted; Skip for anything that does not belong in the books.
 * Every screenshot is approved in Review first; until then it is only counted here, with a link to Review.
 */
// in_review is not a tab: a screenshot comes here only after it is approved in Review (a banner counts the rest).
const TABS: { key: Exclude<CaptureState, 'in_review'>; label: string }[] = [
  { key: 'waiting', label: 'Waiting' },
  { key: 'done', label: 'Done' },
  { key: 'skipped', label: 'Skipped' },
];

export function BookkeepingCaptures() {
  const { companyId = '' } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const [tab, setTab] = useState<Exclude<CaptureState, 'in_review'>>('waiting');
  const base = `/companies/${companyId}`;

  const q = useQuery({
    queryKey: ['de.captures', companyId, tab],
    queryFn: () => dataEntryCaptureApi.list(companyId, tab),
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ['de.captures', companyId] });
  const skip = useMutation({
    mutationFn: (id: string) => dataEntryCaptureApi.skip(companyId, id),
    onSuccess: () => { toast.push('success', 'Skipped — it will not be entered in the books.'); return refresh(); },
    onError: (e: ApiError) => toast.push('error', e.message),
  });
  const toReview = useMutation({
    mutationFn: (id: string) => dataEntryCaptureApi.toReview(companyId, id),
    onSuccess: () => { toast.push('success', 'Sent back to Review — it comes here again once approved.'); return refresh(); },
    onError: (e: ApiError) => toast.push('error', e.message),
  });
  const unskip = useMutation({
    mutationFn: (id: string) => dataEntryCaptureApi.unskip(companyId, id),
    onSuccess: () => { toast.push('success', 'Moved back to Waiting.'); return refresh(); },
    onError: (e: ApiError) => toast.push('error', e.message),
  });

  if (q.isLoading) return <Loading />;
  if (q.isError) return <ErrorNote message={(q.error as Error).message} />;
  const data = q.data!;

  const columns: Column<CaptureItem>[] = [
    { key: 'file', label: 'Picture', width: '72px', render: (r) => <CaptureFile item={r} compact /> },
    { key: 'date', label: 'Date', width: '104px', value: (r) => r.date ?? '' },
    {
      key: 'what', label: 'Details',
      value: (r) => r.prefill.narration,
      render: (r) => (
        <div className="space-y-1">
          <div className="text-neutral-900">
            <span className="font-medium">{r.source === 'bill' ? 'Bill' : r.direction === 'inflow' ? 'Received from' : 'Paid to'}</span>{' '}
            {r.counterparty ?? (r.message ? <span className="text-neutral-600">“{r.message}”</span> : <span className="text-neutral-400">not read</span>)}
          </div>
          <div className="text-11 text-neutral-500">
            {SOURCE_LABEL[r.source]}{r.utr ? ` · UTR ${r.utr}` : ''}{r.bill_no ? ` · Bill ${r.bill_no}` : ''}
            {r.prefill.ledger_name && tab === 'waiting' ? <> · last entered under <span className="text-neutral-700">{r.prefill.ledger_name}</span></> : null}
          </div>
          {tab === 'waiting' ? <CaptureWarnings item={r} base={base} /> : null}
        </div>
      ),
    },
    { key: 'amount', label: 'Amount', align: 'right', width: '130px', value: (r) => (r.amount_paise ?? 0) / 100, render: (r) => (r.amount_paise != null ? <Money paise={r.amount_paise} /> : <span className="text-neutral-400">—</span>) },
    {
      key: 'action', label: '', align: 'right', width: '340px',
      render: (r) => {
        if (r.state === 'done' && r.voucher) {
          return <Link to={`${base}/vouchers/${r.voucher.id}`} className="text-12 text-gold hover:underline">Voucher {r.voucher.number} →</Link>;
        }
        if (r.state === 'skipped') {
          return <Button size="sm" variant="secondary" disabled={unskip.isPending} onClick={() => unskip.mutate(r.id)}>Undo skip</Button>;
        }
        return (
          <div className="inline-flex gap-2">
            <Button size="sm" variant="secondary" disabled={toReview.isPending} onClick={() => toReview.mutate(r.id)} data-testid={`to-review-${r.id}`} title="Approved by mistake? Send it back to Review to check again.">Back to Review</Button>
            <Button size="sm" variant="secondary" disabled={skip.isPending} onClick={() => skip.mutate(r.id)}>Skip</Button>
            <Button size="sm" variant="primary" onClick={() => navigate(`${base}/vouchers/new?capture=${r.id}`)} data-testid={`make-voucher-${r.id}`}>Make voucher</Button>
          </div>
        );
      },
    },
  ];

  return (
    <div data-testid="de-captures">
      <ReportHeader
        title="Screenshots"
        subtitle="What the client sent on WhatsApp or by upload — payment screenshots, bills and payment messages — read by LedgerLens. Nothing is entered in the books until you post it."
      />

      {!data.linked ? (
        <Panel>
          <div className="px-3 py-6 text-13 text-neutral-500">
            This company is not linked to a LedgerLens client, so there are no screenshots to show. Link it to a client in{' '}
            <Link to="/companies" className="text-gold hover:underline">Manage companies</Link>.
          </div>
        </Panel>
      ) : (
        <>
          {data.counts.in_review ? (
            <div className="mb-3 rounded border border-amber-200 bg-amber-50 px-3 py-2 text-12 text-amber-900" data-testid="captures-in-review">
              <strong>{data.counts.in_review}</strong> screenshot{data.counts.in_review === 1 ? ' is' : 's are'} still in Review. Approve {data.counts.in_review === 1 ? 'it' : 'them'} there and {data.counts.in_review === 1 ? 'it comes' : 'they come'} here, ready for a voucher.{' '}
              <a href={`/review?client=${data.client_id}`} className="font-medium underline">Open Review →</a>
            </div>
          ) : null}
          <div className="flex items-center gap-2 mb-3">
            {TABS.map((t) => (
              <button
                key={t.key}
                type="button"
                onClick={() => setTab(t.key)}
                className={`h-8 px-3 text-12 rounded border ${tab === t.key ? 'bg-neutral-100 border-neutral-300 text-neutral-900 font-medium' : 'bg-white border-neutral-200 text-neutral-600 hover:bg-neutral-50'}`}
              >
                {t.label} <span className="text-neutral-500">({data.counts[t.key]})</span>
              </button>
            ))}
          </div>
          <Panel>
            <DataTable
              columns={columns}
              rows={data.items}
              rowKey={(r) => r.id}
              minWidth="820px"
              empty={tab === 'waiting' ? 'Nothing waiting — every screenshot from this client is entered or skipped.' : tab === 'done' ? 'Nothing entered from screenshots yet.' : 'Nothing skipped.'}
            />
          </Panel>
        </>
      )}
    </div>
  );
}
