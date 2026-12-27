'use client';
import * as React from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Check, ChevronLeft, ChevronRight, Inbox, RefreshCw } from 'lucide-react';
import { Badge, Button, Card, Dialog, EmptyState, KeyboardHint, Select, useToast } from '@ledgerlens/ui';
import type { TxnDTO } from '../../ledger/server/transactions';
import { api } from '../../shared/ui/fetch';
import { useLive } from '../../shared/ui/shell/live';
import { AskInGroup } from '../../ledger/ui/ask-menu';
import { TxnFields, draftOf, firstFlaggedField, patchOf, type Draft } from '../../ledger/ui/fields';
import { istDateTime } from '../../shared/ui/format';
import { SourceRowView } from './source-row';
import { BillPanel, ProofView, SamePaymentPanel, SourceBadge } from '../../ledger/ui/proof-panel';

const SHORTCUTS: [string, string][] = [
  ['A', 'Approve (saves edits)'],
  ['E', 'Edit — focus the first flagged field'],
  ['R', 'Reject (not a payment)'],
  ['D', 'Mark duplicate'],
  ['J / K', 'Next / previous'],
  ['W', 'Ask in group'],
  ['?', 'Show shortcuts'],
  ['Esc', 'Leave a field'],
];

export function ReviewQueue({ items: initial, clients, flags, presets, canReview, held, counts }: { held: boolean; counts: { review: number; held: number }; items: TxnDTO[]; clients: { id: string; name: string }[]; flags: string[]; presets: string[]; canReview: boolean }) {
  const router = useRouter();
  const params = useSearchParams();
  const toast = useToast();
  const [items, setItems] = React.useState(initial);
  const [i, setI] = React.useState(0);
  const [draft, setDraft] = React.useState<Draft | null>(initial[0] ? draftOf(initial[0]) : null);
  const [busy, setBusy] = React.useState(false);
  const [help, setHelp] = React.useState(false);
  const [newCount, setNewCount] = React.useState(0);
  const askRef = React.useRef<(() => void) | null>(null);
  const panelRef = React.useRef<HTMLDivElement>(null);
  const touch = React.useRef<{ x: number; y: number } | null>(null);
  const cur = items[i];

  React.useEffect(() => setItems(initial), [initial]);
  React.useEffect(() => {
    setDraft(cur ? draftOf(cur) : null);
  }, [cur]);
  useLive((e) => {
    if (e.type === 'capture' && e.reviewState === 'needs_review') setNewCount((n) => n + 1);
  });

  const go = React.useCallback((d: number) => setI((x) => Math.max(0, Math.min(items.length - 1, x + d))), [items.length]);

  const act = React.useCallback(
    async (action: 'approve' | 'reject' | 'duplicate' | 'skip') => {
      if (!cur || !draft || busy) return;
      if (action === 'skip') {
        go(1);
        return;
      }
      setBusy(true);
      try {
        if (action === 'approve') {
          const patch = patchOf(cur, draft);
          if (Object.keys(patch).length) await api(`/api/transactions/${cur.id}`, { method: 'PATCH', json: patch });
        }
        await api(`/api/transactions/${cur.id}/review`, { json: { action, duplicateOf: action === 'duplicate' ? cur.duplicateOf ?? undefined : undefined } });
        const done = cur;
        setItems((xs) => xs.filter((x) => x.id !== done.id));
        setI((x) => Math.min(x, items.length - 2));
        const verb = { approve: 'Approved', reject: 'Rejected', duplicate: 'Marked duplicate' }[action];
        toast({
          text: `${verb} · ${done.shortId}`,
          action: {
            label: 'Undo',
            onClick: async () => {
              await api(`/api/transactions/${done.id}/review`, { json: { action: 'reopen' } });
              setItems((xs) => [done, ...xs]);
              setI(0);
            },
          },
        });
      } catch (e) {
        toast({ text: (e as Error).message });
      } finally {
        setBusy(false);
      }
    },
    [cur, draft, busy, go, items.length, toast],
  );

  /** Send the image through the AI again (stronger model on a failed check); the fresh reading lands in the books or back here. */
  const reread = React.useCallback(async () => {
    if (!cur || busy) return;
    setBusy(true);
    try {
      await api(`/api/transactions/${cur.id}/reread`, { json: {} });
      const done = cur;
      setItems((xs) => xs.filter((x) => x.id !== done.id));
      setI((x) => Math.min(x, items.length - 2));
      toast({ text: `Reading ${done.shortId} again — it comes back here only if something is still unclear` });
    } catch (e) {
      toast({ text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }, [cur, busy, items.length, toast]);

  const focusFlagged = React.useCallback(() => {
    if (!cur) return;
    const f = firstFlaggedField(cur) ?? 'amount';
    const el = panelRef.current?.querySelector<HTMLInputElement>(`[data-field="${f}"]`) ?? panelRef.current?.querySelector<HTMLInputElement>('input');
    el?.focus({ preventScroll: true });
    el?.select?.();
  }, [cur]);

  // New item: release focus from the previous item's field so single-key shortcuts work immediately.
  // The flagged field stays highlighted; E jumps into it (E → type → Enter approves).
  React.useEffect(() => {
    const el = document.activeElement as HTMLElement | null;
    if (el && panelRef.current?.contains(el)) el.blur();
  }, [cur?.id]);

  React.useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      const typing = /INPUT|TEXTAREA|SELECT/.test(t.tagName) || t.isContentEditable;
      if (e.key === 'Escape' && typing) {
        t.blur();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      // Enter inside a field = approve (fast path after fixing a value)
      if (typing && e.key === 'Enter' && canReview) {
        e.preventDefault();
        void act('approve');
        return;
      }
      if (typing || document.querySelector('[role="dialog"]')) return;
      const k = e.key.toLowerCase();
      if (k === 'j') go(1);
      else if (k === 'k') go(-1);
      else if (e.key === '?') setHelp(true);
      else if (!canReview) return;
      else if (k === 'a') void act('approve');
      else if (k === 'r') void act('reject');
      else if (k === 'd') void act('duplicate');
      else if (k === 'e') {
        e.preventDefault();
        focusFlagged();
      } else if (k === 'w') askRef.current?.();
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [act, go, focusFlagged, canReview]);

  const setFilter = (k: string, v: string) => {
    const p = new URLSearchParams(params.toString());
    if (v) p.set(k, v);
    else p.delete(k);
    router.push(`/review?${p.toString()}`);
  };

  const header = (
    <div className="mb-4 flex flex-wrap items-center gap-3">
      <div className="min-w-0">
        <h1 className="text-[28px] font-semibold leading-[1.2] tracking-tight">
          Review <span className="text-text-3">·</span> <span className="num">{items.length}</span> <span className="text-[15px] font-normal text-text-3">left</span>
        </h1>
        <p className="mt-1 text-[14px] text-text-3">{held ? 'Kept out of the books until the missing or wrong detail is filled in.' : 'Check what the AI wasn’t sure about, fix it, then approve.'}</p>
      </div>
      <nav aria-label="Review lists" className="flex rounded-[var(--radius-sm)] border border-line bg-surface p-1">
        {([['/review', 'To review', counts.review, !held], ['/review?show=held', 'Held, needs a fix', counts.held, held]] as const).map(([href, label, n, on]) => (
          <Link key={href} href={href} aria-current={on ? 'page' : undefined} className={`flex h-9 items-center gap-1.5 rounded-[7px] px-3 text-[13px] font-medium ${on ? 'bg-gold-tint text-gold-ink' : 'text-text-2 hover:text-text'}`}>
            {label} <span className="num">{n}</span>
          </Link>
        ))}
      </nav>
      <div className="ml-auto flex flex-wrap items-center gap-2">
        <Select aria-label="Client" className="h-9 w-44 text-sm" value={params.get('client') ?? ''} onChange={(e) => setFilter('client', e.target.value)}>
          <option value="">Client: All</option>
          {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </Select>
        <Select aria-label="Flag" className="h-9 w-44 text-sm" value={params.get('flag') ?? ''} onChange={(e) => setFilter('flag', e.target.value)}>
          <option value="">Flag: All</option>
          {flags.map((f) => <option key={f} value={f}>{f}</option>)}
        </Select>
        <Select aria-label="Order" className="h-9 w-36 text-sm" value={params.get('sort') ?? ''} onChange={(e) => setFilter('sort', e.target.value)}>
          <option value="">Newest first</option>
          <option value="old">Oldest first</option>
        </Select>
        {items.length ? (
          <div className="flex items-center gap-1">
            <span className="num px-1 text-[13px] text-text-3">{i + 1} of {items.length}</span>
            <Button size="sm" variant="ghost" aria-label="Previous (K)" onClick={() => go(-1)} disabled={i === 0}><ChevronLeft size={16} /></Button>
            <Button size="sm" variant="ghost" aria-label="Next (J)" onClick={() => go(1)} disabled={i >= items.length - 1}><ChevronRight size={16} /></Button>
          </div>
        ) : null}
      </div>
      {newCount > 0 ? (
        <button className="w-full rounded-[var(--radius-sm)] bg-info-tint px-3 py-2 text-left text-[13px] font-medium text-info" onClick={() => { setNewCount(0); router.refresh(); }}>
          {newCount} new item{newCount > 1 ? 's' : ''} arrived — load
        </button>
      ) : null}
    </div>
  );

  if (!cur || !draft)
    return (
      <>
        {header}
        <Card>
          <EmptyState icon={<Inbox size={22} strokeWidth={1.5} />} title={held ? 'Nothing is held' : counts.held ? 'Nothing to review here' : 'All caught up'} body={held ? 'Every entry has the details it needs.' : counts.held ? `${counts.held} ${counts.held === 1 ? 'entry is' : 'entries are'} held off the books because a detail is missing or wrong. Open “Held, needs a fix” to finish ${counts.held === 1 ? 'it' : 'them'}.` : 'Nothing needs review. New screenshots, bills and messages that fail a check land here automatically.'} action={<Button variant="secondary" onClick={() => router.push('/ledger')}>Open books</Button>} />
        </Card>
      </>
    );

  return (
    <>
      {header}
      <div
        className="grid gap-4 md:grid-cols-2 lg:grid-cols-[55fr_45fr]"
        onTouchStart={(e) => (touch.current = { x: e.touches[0]!.clientX, y: e.touches[0]!.clientY })}
        onTouchEnd={(e) => {
          const s = touch.current;
          touch.current = null;
          if (!s || window.innerWidth >= 640) return;
          const dx = e.changedTouches[0]!.clientX - s.x;
          const dy = e.changedTouches[0]!.clientY - s.y;
          if (Math.abs(dx) < 80 || Math.abs(dy) > 60) return;
          if (dx > 0 && canReview) void act('approve');
          else if (dx < 0) {
            const from = i;
            go(1);
            toast({ text: 'Skipped', action: { label: 'Undo', onClick: () => setI(from) } });
          }
        }}
      >
        {cur.sheetUrl ? (
          <SourceRowView key={cur.id} id={cur.id} fileUrl={cur.sheetUrl} className="h-[42vh] md:h-[calc(100dvh-220px)] md:min-h-[480px]" />
        ) : (
          <ProofView key={cur.id} src={cur.imageUrl} isPdf={cur.isPdf} text={cur.textBody} alt={`Proof ${cur.shortId}`} className="h-[42vh] md:h-[calc(100dvh-220px)] md:min-h-[480px]" />
        )}
        <Card className="flex flex-col">
          <div className="border-b border-line px-4 py-3">
            <div className="font-medium">
              {cur.clientName ?? 'Unassigned'} <span className="text-text-3">· posted by {cur.senderName ?? 'unknown'}</span> <SourceBadge source={cur.source} />
            </div>
            <div className="num text-[13px] text-text-3">{istDateTime(cur.messageTs)}{cur.caption ? ` · “${cur.caption}”` : ''}</div>
            {cur.flags.length ? (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {cur.flags.map((f) => (
                  <Badge key={f.code} tone={f.severity === 'critical' ? 'bad' : f.severity === 'duplicate' ? 'neutral' : 'warn'}>{f.label}</Badge>
                ))}
              </div>
            ) : null}
          </div>
          <div ref={panelRef} className="flex flex-1 flex-col gap-3 overflow-y-auto px-2 py-2">
            {cur.sameCandidates.length && canReview ? (
              <SamePaymentPanel
                t={cur}
                onDone={() => {
                  setItems((xs) => xs.filter((x) => x.id !== cur.id));
                  router.refresh();
                }}
              />
            ) : null}
            {cur.bill ? <BillPanel bill={cur.bill} /> : null}
            <TxnFields t={cur} draft={draft} setDraft={setDraft} readOnly={!canReview} />
          </div>
          <div className="flex flex-col gap-3 border-t border-line px-4 py-3">
            {canReview ? (
              <>
                <div className="hidden sm:block">
                  <AskInGroup txnId={cur.id} presets={presets} openRef={askRef} />
                </div>
                <div className="flex flex-wrap justify-end gap-2">
                  {cur.source === 'screenshot' || cur.source === 'bill' ? (
                    <Button variant="ghost" onClick={() => void reread()} disabled={busy} className="mr-auto" title="Send this image through the AI again">
                      <RefreshCw size={15} strokeWidth={2} /> Read again with AI
                    </Button>
                  ) : null}
                  <Button variant="danger" kbd="R" onClick={() => act('reject')} disabled={busy}>Reject</Button>
                  <Button variant="secondary" kbd="D" onClick={() => act('duplicate')} disabled={busy} className="hidden sm:inline-flex">Duplicate</Button>
                  <Button variant="accent" kbd="A" onClick={() => act('approve')} loading={busy} className="min-w-32">
                    <Check size={16} strokeWidth={2} /> Approve
                  </Button>
                </div>
              </>
            ) : (
              <p className="text-[13px] text-text-3">Read-only — your role can view but not approve.</p>
            )}
            <div className="hidden flex-wrap gap-x-4 gap-y-1 sm:flex">
              <KeyboardHint keys={['J', 'K']} label="next/prev" />
              <KeyboardHint keys={['E']} label="edit" />
              <KeyboardHint keys={['?']} label="shortcuts" />
            </div>
            <p className="text-center text-[12px] text-text-3 sm:hidden">Swipe right = approve · left = skip</p>
          </div>
        </Card>
      </div>
      <Dialog open={help} onOpenChange={setHelp} title="Keyboard shortcuts">
        <ul className="flex flex-col gap-2">
          {SHORTCUTS.map(([k, l]) => (
            <li key={k} className="flex items-center justify-between gap-4 text-sm">
              <span className="text-text-2">{l}</span>
              <kbd className="num rounded border border-line-strong px-2 text-[12px]">{k}</kbd>
            </li>
          ))}
        </ul>
      </Dialog>
    </>
  );
}
