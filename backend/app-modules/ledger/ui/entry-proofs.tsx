'use client';
import * as React from 'react';
import { ChevronLeft, ChevronRight, Scissors } from 'lucide-react';
import { Badge, Button, Dialog, useToast } from '@ledgerlens/ui';
import { api } from '../../shared/ui/fetch';
import { istDateTime } from '../../shared/ui/format';
import { PROOF_ICON, PROOF_LABEL, ProofView } from './proof-panel';

export interface ProofRow { captureId: string; kind: 'screenshot' | 'bill' | 'text'; isPrimary: boolean; at: string; sender: string | null; text: string | null; isPdf: boolean; available: boolean }

/** All proofs of one entry; opens a viewer that pages through them. A merged proof can be split back out. */
export function EntryProofs({ entryId, proofs, canEdit, onChanged }: { entryId: string; proofs: ProofRow[]; canEdit: boolean; onChanged: () => void }) {
  const [open, setOpen] = React.useState<number | null>(null);
  return (
    <section>
      <h3 className="micro mb-2">Proofs ({proofs.length})</h3>
      <ul className="flex flex-wrap gap-2">
        {proofs.map((p, i) => {
          const Icon = PROOF_ICON[p.kind];
          return (
            <li key={p.captureId}>
              <button type="button" onClick={() => setOpen(i)} className="flex min-h-11 items-center gap-2 rounded-[var(--radius-sm)] border border-line px-3 py-2 text-left text-[13px] hover:bg-surface-2">
                <Icon size={16} />
                <span>
                  {PROOF_LABEL[p.kind]}
                  {p.isPrimary ? <Badge tone="info" className="ml-1.5">Main</Badge> : null}
                  <span className="num block text-[12px] text-text-3">{istDateTime(p.at)}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {open != null ? <ProofPager entryId={entryId} proofs={proofs} start={open} canEdit={canEdit} onClose={() => setOpen(null)} onChanged={onChanged} /> : null}
    </section>
  );
}

export function ProofPager({ entryId, proofs, start, canEdit, onClose, onChanged, srcOf }: { entryId?: string; proofs: ProofRow[]; start: number; canEdit?: boolean; onClose: () => void; onChanged?: () => void; srcOf?: (captureId: string) => string }) {
  const toast = useToast();
  const [i, setI] = React.useState(start);
  const [busy, setBusy] = React.useState(false);
  const p = proofs[i]!;
  const src = srcOf ? srcOf(p.captureId) : `/api/captures/${p.captureId}/image`;
  async function split() {
    if (!entryId) return;
    setBusy(true);
    try {
      await api(`/api/transactions/${entryId}/split`, { json: { captureId: p.captureId } });
      toast({ text: 'Split into its own entry — it is waiting in Review' });
      onClose();
      onChanged?.();
    } catch (e) {
      toast({ text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={`${PROOF_LABEL[p.kind]} · ${i + 1} of ${proofs.length}`}>
      <div className="flex flex-col gap-3">
        {p.available || p.text != null ? <ProofView src={src} isPdf={p.isPdf} text={p.text} alt={PROOF_LABEL[p.kind]} className="h-[60vh]" /> : <p className="text-sm text-text-3">Removed under the retention policy.</p>}
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="ghost" aria-label="Previous proof" disabled={i === 0} onClick={() => setI(i - 1)} className="min-h-11 min-w-11"><ChevronLeft size={16} /></Button>
          <Button size="sm" variant="ghost" aria-label="Next proof" disabled={i >= proofs.length - 1} onClick={() => setI(i + 1)} className="min-h-11 min-w-11"><ChevronRight size={16} /></Button>
          <span className="text-[13px] text-text-3">{p.sender ? `Sent by ${p.sender} · ` : ''}<span className="num">{istDateTime(p.at)}</span></span>
          {canEdit && entryId && proofs.length > 1 ? (
            <Button size="sm" variant="secondary" className="ml-auto min-h-11" loading={busy} onClick={split}><Scissors size={14} /> Split this proof into its own entry</Button>
          ) : null}
        </div>
      </div>
    </Dialog>
  );
}
