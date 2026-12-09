'use client';
import Link from 'next/link';
import { Badge, Card } from '@ledgerlens/ui';
import { FileText } from 'lucide-react';
import type { UncheckedProof } from '../server/unchecked-proofs';
import { istDateTime } from '../../shared/ui/format';

const WHY: Record<UncheckedProof['status'], { label: string; tone: 'warn' | 'bad' | 'neutral' | 'info'; hint: string }> = {
  awaiting_key: { label: 'Waiting for API key', tone: 'warn', hint: 'Add the AI key in Settings → API keys and it is read by itself.' },
  failed: { label: 'Could not read', tone: 'bad', hint: 'Open it and add the entry by hand, or send a clearer copy.' },
  not_payment: { label: 'Not seen as a payment', tone: 'neutral', hint: 'If this is a payment or bill, mark it as one in Photos.' },
  received: { label: 'Reading…', tone: 'info', hint: 'Still being read.' },
  queued: { label: 'Reading…', tone: 'info', hint: 'Still being read.' },
  processing: { label: 'Reading…', tone: 'info', hint: 'Still being read.' },
};

/** Proof that was sent but never became an entry, so it could not be compared with the bank. */
export function UncheckedProofsCard({ items, clientId }: { items: UncheckedProof[]; clientId: string }) {
  if (!items.length) return null;
  const photos = `/clients/${clientId}?tab=photos`;
  return (
    <Card className="mt-4">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">
        <h2 className="text-[15px] font-semibold">Proof not checked <span className="num text-text-3">({items.length})</span></h2>
        <span className="text-[13px] text-text-3">These were sent but could not be read, so they are not compared with the bank yet.</span>
      </div>
      <ul className="divide-y divide-line">
        {items.map((p) => {
          const w = WHY[p.status];
          return (
            <li key={p.id}>
              <Link href={photos} className="flex min-h-14 items-center gap-3 px-4 py-2 text-sm hover:bg-surface-2">
                <span className="grid h-11 w-11 shrink-0 place-items-center overflow-hidden rounded-md border border-line bg-surface-2">
                  {p.hasImage && !p.isPdf ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={`/api/captures/${p.id}/image`} alt="" loading="lazy" className="h-full w-full object-cover object-top" />
                  ) : (
                    <FileText size={18} className="text-text-3" />
                  )}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{p.docName ?? p.caption ?? (p.isPdf ? 'PDF' : 'Picture')}{p.sender ? <span className="text-text-3"> · from {p.sender}</span> : null}</span>
                  <span className="block text-[12px] text-text-3">{istDateTime(p.at)} · {w.hint}</span>
                </span>
                <Badge tone={w.tone}>{w.label}</Badge>
              </Link>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
