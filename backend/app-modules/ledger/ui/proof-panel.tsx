'use client';
import * as React from 'react';
import { FileText, MessageSquareText, Receipt, Smartphone } from 'lucide-react';
import { Badge, Button, ImageViewer, useToast } from '@ledgerlens/ui';
import type { BillInfo, TxnDTO } from '../server/transactions';
import { api } from '../../shared/ui/fetch';
import { inr, istDate, istDateTime } from '../../shared/ui/format';

export const PROOF_ICON = { screenshot: Smartphone, bill: Receipt, text: MessageSquareText } as const;
export const PROOF_LABEL = { screenshot: 'Payment screenshot', bill: 'Bill / invoice', text: 'WhatsApp message' } as const;

/** One proof: a picture (zoomable), a PDF (inline), or a WhatsApp text message (chat bubble). */
export function ProofView({ src, isPdf, text, alt, className }: { src: string; isPdf?: boolean; text?: string | null; alt: string; className?: string }) {
  if (text != null)
    return (
      <div className={`flex items-start justify-center rounded-[var(--radius)] border border-line bg-surface-2 p-6 ${className ?? ''}`}>
        <div className="max-w-sm rounded-2xl rounded-tl-sm bg-surface px-4 py-3 text-[15px] shadow-sm">
          <div className="mb-1 flex items-center gap-1.5 text-[12px] text-text-3">
            <MessageSquareText size={13} /> WhatsApp message
          </div>
          <p className="whitespace-pre-wrap break-words">{text}</p>
        </div>
      </div>
    );
  if (isPdf)
    return (
      <div className={`flex flex-col overflow-hidden rounded-[var(--radius)] border border-line ${className ?? ''}`}>
        <iframe src={src} title={alt} className="min-h-0 w-full flex-1 bg-white" />
        <a href={`${src}?original=1`} target="_blank" rel="noreferrer" className="flex items-center gap-1.5 border-t border-line px-3 py-2 text-[13px] underline">
          <FileText size={14} /> Open the PDF
        </a>
      </div>
    );
  return <ImageViewer src={src} alt={alt} className={className} />;
}

/** Bill / invoice fields as read from the picture (§5.5), shown instead of UPI fields. */
export function BillPanel({ bill }: { bill: BillInfo }) {
  const rows: [string, React.ReactNode][] = [
    ['Shop / supplier', bill.merchant ?? '—'],
    ['GSTIN', bill.gstin ?? '—'],
    ['Bill no.', bill.billNo ?? '—'],
    ['Bill date (as printed)', bill.billDate ?? '—'],
    ['Total (as printed)', bill.total ?? '—'],
    ['Paid by (as printed)', bill.payMode ? ({ cash: 'Cash', upi: 'UPI', card: 'Card', bank_transfer: 'Bank transfer', cheque: 'Cheque' } as Record<string, string>)[bill.payMode] ?? bill.payMode : 'Not printed'],
  ];
  if (bill.cardLast4) rows.push(['Card', `•••• ${bill.cardLast4}`]);
  return (
    <section className="rounded-[var(--radius-sm)] border border-line p-3">
      <h3 className="micro mb-2 flex items-center gap-1.5"><Receipt size={13} /> Bill details</h3>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[13px]">
        {rows.map(([k, v]) => (
          <React.Fragment key={k}>
            <dt className="text-text-3">{k}</dt>
            <dd className="num break-words">{v}</dd>
          </React.Fragment>
        ))}
      </dl>
      {bill.totalsSeen.length > 1 ? (
        <p className="mt-2 text-[12px] text-text-2">
          Totals seen on the bill: <span className="num">{bill.totalsSeen.join(' · ')}</span> — check which one was paid.
        </p>
      ) : null}
    </section>
  );
}

type Cand = { id: string; shortId: string; amountPaise: number | null; txnAt: string | null; partyName: string | null; utr: string | null; source: string; captureId: string | null };

/** POSSIBLE_SAME_PAYMENT: the candidates side by side with "Same payment: attach" / "Different payment". */
export function SamePaymentPanel({ t, onDone }: { t: TxnDTO; onDone: () => void }) {
  const toast = useToast();
  const [cands, setCands] = React.useState<Cand[] | null>(null);
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => {
    void api<{ candidates: Cand[] }>(`/api/transactions/${t.id}/same-payment`).then((r) => setCands(r.candidates));
  }, [t.id]);
  async function act(json: Record<string, unknown>) {
    setBusy(true);
    try {
      await api(`/api/transactions/${t.id}/same-payment`, { json });
      toast({ text: json.action === 'attach' ? 'Attached — one entry, two proofs' : 'Kept as a separate payment' });
      onDone();
    } catch (e) {
      toast({ text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="rounded-[var(--radius-sm)] border border-warn/40 bg-warn-tint/40 p-3">
      <h3 className="mb-1 text-[13px] font-medium">Is this the same payment as one already in the books?</h3>
      <p className="mb-3 text-[12px] text-text-2">Same amount, within a day. Attach it as extra proof, or keep it as a different payment.</p>
      {!cands ? (
        <p className="text-[13px] text-text-3">Loading…</p>
      ) : (
        <ul className="grid gap-2 sm:grid-cols-2">
          {cands.map((c) => {
            const Icon = PROOF_ICON[(c.source === 'manual' || c.source === 'statement' || c.source === 'kanakku' ? 'text' : c.source) as keyof typeof PROOF_ICON] ?? Smartphone;
            return (
              <li key={c.id} className="flex flex-col gap-2 rounded-[var(--radius-sm)] border border-line bg-surface p-2">
                {c.captureId ? (
                  // eslint-disable-next-line @next/next/no-img-element -- auth-checked route
                  <img src={`/api/captures/${c.captureId}/image`} alt={`Entry ${c.shortId}`} className="h-28 w-full rounded object-cover object-top" />
                ) : null}
                <div className="flex items-center gap-1.5 text-[13px]">
                  <Icon size={14} /> <span className="num font-medium">{inr(c.amountPaise)}</span>
                  <span className="text-text-3">· {istDate(c.txnAt)}</span>
                </div>
                <div className="truncate text-[12px] text-text-2">{c.partyName ?? '—'}{c.utr ? ` · UTR ${c.utr}` : ''}</div>
                <Button size="sm" variant="secondary" disabled={busy} onClick={() => act({ action: 'attach', targetId: c.id })} className="min-h-10">
                  Same payment: attach
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      <Button size="sm" variant="ghost" className="mt-2 min-h-10" disabled={busy} onClick={() => act({ action: 'different' })}>
        Different payment
      </Button>
    </section>
  );
}

/** Proof icons for a book row (one per proof). */
export function ProofIcons({ kinds, onOpen }: { kinds: ('screenshot' | 'bill' | 'text')[]; onOpen?: () => void }) {
  if (!kinds.length) return <span className="text-text-3">—</span>;
  return (
    <button type="button" onClick={onOpen} className="inline-flex min-h-8 items-center gap-1 rounded px-1 text-text-2 hover:bg-surface-2" aria-label={`${kinds.length} proof${kinds.length > 1 ? 's' : ''}: ${kinds.map((k) => PROOF_LABEL[k]).join(', ')}`}>
      {kinds.map((k, i) => {
        const Icon = PROOF_ICON[k];
        return <Icon key={i} size={15} aria-hidden />;
      })}
    </button>
  );
}

export function SourceBadge({ source }: { source: string }) {
  const label = ({ screenshot: 'Screenshot', bill: 'Bill', text: 'Message', manual: 'Added by hand', kanakku: 'From Kanakku' } as Record<string, string>)[source] ?? source;
  return <Badge tone="neutral">{label}</Badge>;
}

export { istDateTime };
