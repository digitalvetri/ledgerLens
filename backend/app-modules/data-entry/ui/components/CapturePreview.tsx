import { AlertTriangle, FileText, MessageSquare } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { CaptureItem } from '../lib/bookkeeping';
import { Money, Panel } from '../ui';

/**
 * What LedgerLens read from a screenshot, bill or WhatsApp message, with the picture itself — shown beside the
 * voucher form when a voucher is made from it, and on the voucher it became (LedgerLens addition).
 */
export const SOURCE_LABEL: Record<CaptureItem['source'], string> = { screenshot: 'Screenshot', bill: 'Bill', text: 'WhatsApp message' };

export function CapturePreview({ item, base, title = 'From the client' }: { item: CaptureItem; base: string; title?: string }) {
  return (
    <Panel title={title}>
      <div className="p-3 space-y-3" data-testid="capture-preview">
        <CaptureFile item={item} />
        <dl className="grid grid-cols-[96px_1fr] gap-x-2 gap-y-1 text-12">
          <dt className="text-neutral-500">Type</dt>
          <dd className="text-neutral-900">{SOURCE_LABEL[item.source]} · {item.source === 'bill' ? 'Bill' : item.direction === 'inflow' ? 'Money received' : 'Money paid'}</dd>
          <dt className="text-neutral-500">{item.direction === 'inflow' ? 'From' : 'To'}</dt>
          <dd className="text-neutral-900">{item.counterparty ?? '—'}</dd>
          <dt className="text-neutral-500">Amount</dt>
          <dd className="text-neutral-900">{item.amount_paise != null ? <Money paise={item.amount_paise} /> : '— (not read)'}</dd>
          <dt className="text-neutral-500">Date</dt>
          <dd className="text-neutral-900">{item.date ?? '—'}</dd>
          {item.utr ? (<><dt className="text-neutral-500">UTR / Ref</dt><dd className="text-neutral-900 font-mono">{item.utr}</dd></>) : null}
          {item.bill_no ? (<><dt className="text-neutral-500">Bill no.</dt><dd className="text-neutral-900">{item.bill_no}</dd></>) : null}
        </dl>
        <CaptureWarnings item={item} base={base} />
      </div>
    </Panel>
  );
}

export function CaptureFile({ item, compact }: { item: CaptureItem; compact?: boolean }) {
  if (item.file && !item.file.is_pdf) {
    return (
      <a href={item.file.url} target="_blank" rel="noreferrer" className="block">
        {/* eslint-disable-next-line @next/next/no-img-element -- a permission-checked API route, not a static asset */}
        <img
          src={item.file.url}
          alt={`${SOURCE_LABEL[item.source]} sent by the client`}
          className={compact ? 'h-12 w-12 object-cover rounded border border-neutral-200' : 'w-full max-h-[420px] object-contain rounded border border-neutral-200 bg-neutral-50'}
          loading="lazy"
        />
      </a>
    );
  }
  if (item.file?.is_pdf) {
    return (
      <a href={item.file.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-12 text-gold hover:underline">
        <FileText size={compact ? 16 : 14} strokeWidth={1.75} /> {compact ? 'PDF' : (item.file.name ?? 'Open the PDF')}
      </a>
    );
  }
  if (item.message) {
    return compact ? (
      <span className="inline-flex items-center gap-1 text-11 text-neutral-500"><MessageSquare size={14} strokeWidth={1.75} /> Text</span>
    ) : (
      <div className="text-13 text-neutral-800 bg-neutral-50 border border-neutral-200 rounded p-2 whitespace-pre-wrap">“{item.message}”</div>
    );
  }
  return compact ? <span className="text-11 text-neutral-400">—</span> : <div className="text-12 text-neutral-500">The picture is no longer kept.</div>;
}

export function CaptureWarnings({ item, base }: { item: CaptureItem; base: string }) {
  const notes: { key: string; text: React.ReactNode }[] = [];
  if (item.duplicate_of) {
    notes.push({
      key: 'dup',
      text: <>Same UTR as voucher <Link to={`${base}/vouchers/${item.duplicate_of.id}`} className="underline">{item.duplicate_of.number}</Link> — probably already entered.</>,
    });
  }
  if (item.txn_status === 'pending') notes.push({ key: 'pending', text: 'The payment showed as pending on the screenshot.' });
  if (item.review_state === 'needs_review') notes.push({ key: 'review', text: 'LedgerLens was not sure of what it read — check the amount and date against the picture.' });
  if (item.amount_paise == null) notes.push({ key: 'amount', text: 'The amount could not be read — type it from the picture.' });
  if (item.previous_voucher_cancelled) notes.push({ key: 'cancelled', text: `Its earlier voucher ${item.voucher?.number ?? ''} was cancelled.` });
  if (!notes.length) return null;
  return (
    <ul className="space-y-1">
      {notes.map((n) => (
        <li key={n.key} className="flex items-start gap-1.5 text-12 text-amber-800 bg-amber-50 rounded px-2 py-1">
          <AlertTriangle size={13} strokeWidth={1.75} className="mt-0.5 flex-shrink-0" />
          <span>{n.text}</span>
        </li>
      ))}
    </ul>
  );
}
