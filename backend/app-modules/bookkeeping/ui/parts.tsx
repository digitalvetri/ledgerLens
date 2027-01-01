'use client';
import * as React from 'react';
import Link from 'next/link';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Badge, cn, Skeleton, useToast } from '@ledgerlens/ui';
import { api } from '../../shared/ui/fetch';
import { ProofIcons } from '../../ledger/ui/proof-panel';
import { ProofPager, type ProofRow } from '../../ledger/ui/entry-proofs';
import { inr } from '../../shared/ui/format';
import { TALLY_LABEL, TALLY_TONE, type BookEntry, type TallyChip } from '@ledgerlens/core/books-model';

/** Virtualised list (TanStack): only the visible rows are in the DOM, so 10k rows scroll smoothly. */
export function VirtualRows<T>({
  items,
  rowHeight,
  keyOf,
  render,
  className,
  testId,
  label,
}: {
  items: T[];
  rowHeight: number;
  keyOf: (t: T) => string;
  render: (t: T, index: number) => React.ReactNode;
  className?: string;
  testId?: string;
  label?: string;
}) {
  const ref = React.useRef<HTMLDivElement>(null);
  const v = useVirtualizer({ count: items.length, getScrollElement: () => ref.current, estimateSize: () => rowHeight, overscan: 10 });
  return (
    <div ref={ref} data-testid={testId} aria-label={label} className={cn('overflow-y-auto overflow-x-hidden overscroll-contain', className)}>
      <div style={{ height: v.getTotalSize(), position: 'relative' }}>
        {v.getVirtualItems().map((vi) => {
          const it = items[vi.index]!;
          return (
            <div key={keyOf(it)} style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: rowHeight, transform: `translateY(${vi.start}px)` }}>
              {render(it, vi.index)}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function TallyBadge({ chip }: { chip: TallyChip }) {
  return <Badge tone={TALLY_TONE[chip]}>{TALLY_LABEL[chip]}</Badge>;
}

/** An amount that opens the entry (and from there its proof). */
export function EntryAmount({ entry, side, className }: { entry: Pick<BookEntry, 'id' | 'amountPaise' | 'direction'>; side: 'in' | 'out'; className?: string }) {
  if (entry.direction !== side) return <span className={cn('block text-right text-text-3', className)}>—</span>;
  return (
    <Link href={`/t/${entry.id}`} prefetch={false} className={cn('num block text-right underline-offset-2 hover:underline', side === 'in' ? 'text-ok' : 'text-text', className)}>
      {inr(entry.amountPaise)}
    </Link>
  );
}

/** Proof icons of one entry; a click pages through all its proofs (screenshot / bill / message). */
export function EntryProofButton({ entry, canEdit, onChanged }: { entry: Pick<BookEntry, 'id' | 'proofs' | 'source'>; canEdit: boolean; onChanged: () => void }) {
  const toast = useToast();
  const [proofs, setProofs] = React.useState<ProofRow[] | null>(null);
  const [busy, setBusy] = React.useState(false);
  if (!entry.proofs.length) return <span className="text-[12px] text-text-3">{entry.source === 'manual' ? 'By hand' : entry.source === 'statement' ? 'Bank statement' : entry.source === 'kanakku' ? 'From Kanakku' : '—'}</span>;
  async function open() {
    setBusy(true);
    try {
      const r = await api<{ proofs: ProofRow[] }>(`/api/entries/${entry.id}/proofs`);
      if (!r.proofs.length) toast({ text: 'This entry has no proof file yet' });
      else setProofs(r.proofs);
    } catch (e) {
      toast({ text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <span className={cn('inline-flex min-h-11 items-center lg:min-h-0', busy && 'opacity-50')}>
        <ProofIcons kinds={entry.proofs} onOpen={() => void open()} />
      </span>
      {proofs ? <ProofPager entryId={entry.id} proofs={proofs} start={0} canEdit={canEdit} onClose={() => setProofs(null)} onChanged={onChanged} /> : null}
    </>
  );
}

export function BooksSkeleton({ tabs = false }: { tabs?: boolean }) {
  return (
    <div role="status" aria-busy="true" aria-label="Loading books" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Skeleton className="h-8 w-56" />
        <Skeleton className="h-10 w-40" />
      </div>
      {tabs ? <Skeleton className="h-11 w-full max-w-md" /> : null}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Skeleton className="h-24" />
        <Skeleton className="h-24" />
        <Skeleton className="h-24" />
        <Skeleton className="h-24" />
      </div>
      <div className="flex flex-col gap-2">
        {Array.from({ length: 8 }, (_, i) => (
          <Skeleton key={i} className="h-12" />
        ))}
      </div>
    </div>
  );
}
