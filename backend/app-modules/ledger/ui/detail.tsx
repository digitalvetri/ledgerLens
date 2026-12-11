'use client';
import * as React from 'react';
import Link from 'next/link';
import { ExternalLink } from 'lucide-react';
import { Badge, Button, Skeleton, useToast } from '@ledgerlens/ui';
import type { TxnDTO } from '../server/transactions';
import { api } from '../../shared/ui/fetch';
import { AskInGroup } from './ask-menu';
import { BillPanel, ProofView, SamePaymentPanel, SourceBadge } from './proof-panel';
import { OwnMovePanel } from './own-move';
import { EntryProofs, type ProofRow } from './entry-proofs';
import { TxnFields, draftOf, patchOf, type Draft } from './fields';
import { RECON_LABEL, inr, reviewLabel, istDateTime, reconTone, reviewTone } from '../../shared/ui/format';

export interface TxnDetailData {
  txn: TxnDTO;
  history: { edits: { id: string; field: string; oldValue: string | null; newValue: string | null; at: string; by: string | null }[]; events: { id: string; action: string; meta: unknown; at: string; by: string | null }[] };
  bank: { id: string; postedAt: string; narration: string; debitPaise: number; creditPaise: number; utr: string | null } | null;
  proofs: ProofRow[];
}

/** Image + fields + edit history + recon match. Used by the ledger side sheet and /t/[id]. */
export function TxnDetail({ data, canEdit, presets, onChanged, layout = 'stack' }: { data: TxnDetailData; canEdit: boolean; presets: string[]; onChanged?: () => void; layout?: 'stack' | 'split' }) {
  const toast = useToast();
  const t = data.txn;
  const [draft, setDraft] = React.useState<Draft>(draftOf(t));
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => setDraft(draftOf(t)), [t]);
  const dirty = Object.keys(safePatch(t, draft)).length > 0;

  async function save() {
    setBusy(true);
    try {
      await api(`/api/transactions/${t.id}`, { method: 'PATCH', json: patchOf(t, draft) });
      toast({ text: 'Saved — change recorded in history' });
      onChanged?.();
    } catch (e) {
      toast({ text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }
  async function review(action: 'approve' | 'reject' | 'reopen') {
    setBusy(true);
    try {
      await api(`/api/transactions/${t.id}/review`, { json: { action } });
      onChanged?.();
    } catch (e) {
      toast({ text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  const image = t.textBody != null || t.imageAvailable ? (
    <ProofView src={t.imageUrl} isPdf={t.isPdf} text={t.textBody} alt={`Proof ${t.shortId}`} className={layout === 'split' ? 'h-[70vh]' : 'h-80'} />
  ) : !t.captureId ? (
    <div className="grid h-40 place-items-center rounded-[var(--radius)] border border-dashed border-line-strong text-sm text-text-3">Added by hand — no proof attached</div>
  ) : (
    <div className="grid h-40 place-items-center rounded-[var(--radius)] border border-dashed border-line-strong text-sm text-text-3">Image removed under the retention policy</div>
  );

  const body = (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={reviewTone(t.reviewState)}>{reviewLabel(t.reviewState, t.flags.map((f) => f.code))}</Badge>
        <Badge tone={reconTone(t.reconState)}>{RECON_LABEL[t.reconState] === '—' ? 'Not reconciled' : RECON_LABEL[t.reconState]}</Badge>
        <SourceBadge source={t.source} />
        <span className="num text-[12px] text-text-3">#{t.shortId} · {t.modelUsed ?? '—'}</span>
      </div>
      {t.ownMove && canEdit ? <OwnMovePanel key={t.id} t={t} onDone={() => onChanged?.()} /> : null}
      {t.sameCandidates.length && canEdit ? <SamePaymentPanel t={t} onDone={() => onChanged?.()} /> : null}
      {t.bill ? <BillPanel bill={t.bill} /> : null}
      {data.proofs.length > 1 || (data.proofs.length && canEdit) ? <EntryProofs entryId={t.id} proofs={data.proofs} canEdit={canEdit} onChanged={() => onChanged?.()} /> : null}
      {t.flags.length ? (
        <div className="flex flex-wrap gap-1.5">
          {t.flags.map((f) => <Badge key={f.code} tone={f.severity === 'critical' ? 'bad' : 'warn'}>{f.label}</Badge>)}
        </div>
      ) : null}
      <div className="text-[13px] text-text-2">
        {t.groupName} · posted by {t.senderPhone ? <a className="underline" href={`https://wa.me/${t.senderPhone.replace(/\D/g, '')}`} target="_blank" rel="noreferrer">{t.senderName}</a> : (t.senderName ?? 'unknown')} · <span className="num">{istDateTime(t.messageTs)}</span>
        {t.caption ? <> · “{t.caption}”</> : null}
      </div>
      <TxnFields t={t} draft={draft} setDraft={setDraft} readOnly={!canEdit} />
      {canEdit ? (
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" disabled={!dirty} loading={busy} onClick={save}>Save changes</Button>
          {t.reviewState === 'needs_review' ? <Button variant="secondary" onClick={() => review('approve')}>Approve</Button> : null}
          {t.reviewState !== 'rejected' ? <Button variant="danger" onClick={() => review('reject')}>Reject</Button> : <Button variant="secondary" onClick={() => review('reopen')}>Reopen</Button>}
          <AskInGroup txnId={t.id} presets={presets} />
        </div>
      ) : null}
      <section>
        <h3 className="micro mb-2">Bank match</h3>
        {data.bank ? (
          <div className="rounded-[var(--radius-sm)] border border-line p-3 text-sm">
            <div className="num">{istDateTime(data.bank.postedAt)} · {inr(data.bank.debitPaise || data.bank.creditPaise)} {data.bank.debitPaise ? 'Dr' : 'Cr'}</div>
            <div className="mt-1 break-all text-[13px] text-text-2">{data.bank.narration}</div>
            {t.reconConfidence ? <div className="mt-1 text-[12px] text-text-3">Matched by {t.reconConfidence === 'high' ? 'UTR' : 'amount + date (medium confidence)'}</div> : null}
          </div>
        ) : (
          <p className="text-sm text-text-3">{t.reconState === 'unmatched' ? 'No matching bank entry — possible fake, failed or other-account payment.' : 'Not reconciled yet.'}</p>
        )}
      </section>
      <section>
        <h3 className="micro mb-2">History</h3>
        {data.history.edits.length + data.history.events.length === 0 ? (
          <p className="text-sm text-text-3">No changes since extraction.</p>
        ) : (
          <ol className="flex flex-col gap-2 text-[13px]">
            {[...data.history.edits.map((e) => ({ id: e.id, at: e.at, text: `${e.by ?? 'System'} changed ${e.field}: ${e.oldValue ?? '—'} → ${e.newValue ?? '—'}` })), ...data.history.events.filter((e) => e.action === 'wa.ask_in_group').map((e) => ({ id: e.id, at: e.at, text: `${e.by ?? 'Someone'} asked in group: “${(e.meta as { text?: string }).text ?? ''}”` }))]
              .sort((a, b) => b.at.localeCompare(a.at))
              .map((h) => (
                <li key={h.id} className="flex gap-3">
                  <span className="num w-32 shrink-0 text-text-3">{istDateTime(h.at)}</span>
                  <span className="break-words text-text-2">{h.text}</span>
                </li>
              ))}
          </ol>
        )}
      </section>
    </div>
  );

  return layout === 'split' ? (
    <div className="grid gap-6 lg:grid-cols-[55fr_45fr]">
      {image}
      {body}
    </div>
  ) : (
    <div className="flex flex-col gap-4 p-5">
      {image}
      {body}
      <Link href={`/t/${t.id}`} className="inline-flex items-center gap-1 text-[13px] text-text-2 underline underline-offset-2">
        Open full record <ExternalLink size={12} />
      </Link>
    </div>
  );
}

function safePatch(t: TxnDTO, d: Draft) {
  try {
    return patchOf(t, d);
  } catch {
    return { invalid: true };
  }
}

export function TxnDetailLoader({ id, canEdit, presets, onChanged }: { id: string; canEdit: boolean; presets: string[]; onChanged?: () => void }) {
  const [data, setData] = React.useState<TxnDetailData | null>(null);
  const load = React.useCallback(() => api<TxnDetailData>(`/api/transactions/${id}`).then(setData), [id]);
  React.useEffect(() => {
    setData(null);
    void load();
  }, [load]);
  if (!data)
    return (
      <div className="flex flex-col gap-3 p-5">
        <Skeleton className="h-80" />
        <Skeleton className="h-10" />
        <Skeleton className="h-10" />
      </div>
    );
  return <TxnDetail data={data} canEdit={canEdit} presets={presets} onChanged={() => { void load(); onChanged?.(); }} />;
}
