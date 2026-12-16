'use client';
import * as React from 'react';
import Link from 'next/link';
import { Badge, EmptyState } from '@ledgerlens/ui';
import { useLive } from '../../shared/ui/shell/live';
import { api } from '../../shared/ui/fetch';
import { inr, istTime, REVIEW_LABEL, reviewTone } from '../../shared/ui/format';

export interface FeedItem {
  id: string;
  at: string;
  group: string;
  amountPaise: number | null;
  review: string | null;
  status: string;
  txnId: string | null;
}

/** Live capture feed (§13.6): new rows slide in with a 1-second gold-tint pulse; aria-live for screen readers. */
/** Eight latest, as cards in two columns of four, so the panel stays short. */
const SHOWN = 8;

export function LiveFeed({ initial }: { initial: FeedItem[] }) {
  const [items, setItems] = React.useState(initial);
  const [fresh, setFresh] = React.useState<Set<string>>(new Set());
  useLive(async (e) => {
    if (e.type !== 'capture' || e.status !== 'extracted' || !e.transactionId) return;
    const r = await api<{ txn: { id: string; amountPaise: number | null; reviewState: string; groupName: string | null; createdAt: string } }>(`/api/transactions/${e.transactionId}`).catch(() => null);
    if (!r) return;
    const item: FeedItem = { id: e.captureId, at: r.txn.createdAt, group: r.txn.groupName ?? '', amountPaise: r.txn.amountPaise, review: r.txn.reviewState, status: 'extracted', txnId: r.txn.id };
    setItems((xs) => [item, ...xs.filter((x) => x.id !== item.id)].slice(0, SHOWN));
    setFresh((s) => new Set(s).add(item.id));
    setTimeout(() => setFresh((s) => { const n = new Set(s); n.delete(item.id); return n; }), 1200);
  });
  if (!items.length)
    return <EmptyState title="Waiting for the first screenshot" body="Post a UPI screenshot in a mapped WhatsApp group — it appears here within seconds." />;
  return (
    <ul aria-live="polite" className="ll-stagger grid gap-x-8 px-5 pb-4 pt-3 sm:grid-cols-2 sm:px-6">
      {items.slice(0, SHOWN).map((f) => (
        <li key={f.id} className={fresh.has(f.id) ? 'll-new rounded-[var(--radius)]' : undefined}>
          <Link
            href={f.txnId ? `/t/${f.txnId}` : '#'}
            className="flex h-full items-center gap-3 border-b border-line py-3.5 transition-colors hover:border-gold"
          >
            <span aria-hidden className="grid size-10 shrink-0 place-content-center rounded-full bg-gold-tint text-[15px] font-semibold text-[var(--link)]">{(f.group || '?').charAt(0).toUpperCase()}</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[14px] font-semibold">{f.group}</span>
              <span className="font-[family-name:var(--font-head)] tabular-nums block text-[13px] text-text-2">{istTime(f.at)}</span>
            </span>
            <span className="flex shrink-0 flex-col items-end gap-1">
              <span className="font-[family-name:var(--font-head)] tabular-nums text-[15px] font-semibold">{f.amountPaise == null ? '—' : inr(f.amountPaise)}</span>
              {f.review ? (
                <Badge tone={reviewTone(f.review)}>{f.review === 'needs_review' ? '! Review' : f.review === 'auto_approved' ? '✓ Auto' : REVIEW_LABEL[f.review]}</Badge>
              ) : (
                <Badge tone={f.status === 'awaiting_key' ? 'warn' : 'neutral'}>{f.status === 'awaiting_key' ? 'Needs API key' : 'Reading…'}</Badge>
              )}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
