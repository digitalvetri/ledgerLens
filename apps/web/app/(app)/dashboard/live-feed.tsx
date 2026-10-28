'use client';
import * as React from 'react';
import Link from 'next/link';
import { Badge, EmptyState } from '@ledgerlens/ui';
import { useLive } from '@/components/shell/live';
import { api } from '@/lib/fetch';
import { inr, istTime, REVIEW_LABEL, reviewTone } from '@/components/txn/format';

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
export function LiveFeed({ initial }: { initial: FeedItem[] }) {
  const [items, setItems] = React.useState(initial);
  const [fresh, setFresh] = React.useState<Set<string>>(new Set());
  useLive(async (e) => {
    if (e.type !== 'capture' || e.status !== 'extracted' || !e.transactionId) return;
    const r = await api<{ txn: { id: string; amountPaise: number | null; reviewState: string; groupName: string | null; createdAt: string } }>(`/api/transactions/${e.transactionId}`).catch(() => null);
    if (!r) return;
    const item: FeedItem = { id: e.captureId, at: r.txn.createdAt, group: r.txn.groupName ?? '', amountPaise: r.txn.amountPaise, review: r.txn.reviewState, status: 'extracted', txnId: r.txn.id };
    setItems((xs) => [item, ...xs.filter((x) => x.id !== item.id)].slice(0, 12));
    setFresh((s) => new Set(s).add(item.id));
    setTimeout(() => setFresh((s) => { const n = new Set(s); n.delete(item.id); return n; }), 1200);
  });
  if (!items.length)
    return <EmptyState title="Waiting for the first screenshot" body="Post a UPI screenshot in a mapped WhatsApp group — it appears here within seconds." />;
  return (
    <ul aria-live="polite" className="ll-stagger divide-y divide-line">
      {items.map((f) => (
        <li key={f.id} className={fresh.has(f.id) ? 'll-new' : undefined}>
          <Link href={f.txnId ? `/t/${f.txnId}` : '#'} className="grid grid-cols-[48px_1fr_auto] items-center gap-3 px-4 py-2.5 hover:bg-surface-2 sm:grid-cols-[56px_1fr_120px_120px]">
            <span className="num text-[13px] text-text-3">{istTime(f.at)}</span>
            <span className="truncate text-sm">{f.group}</span>
            <span className="num hidden text-right text-sm sm:block">{inr(f.amountPaise)}</span>
            <span className="justify-self-end">
              {f.review ? (
                <Badge tone={reviewTone(f.review)}>{f.review === 'needs_review' ? '! Review' : f.review === 'auto_approved' ? '✓' : REVIEW_LABEL[f.review]}</Badge>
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
