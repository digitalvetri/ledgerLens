'use client';
import * as React from 'react';
import Link from 'next/link';
import { Switch, useToast } from '@ledgerlens/ui';
import { api } from '../../shared/ui/fetch';
import { useLive } from '../../shared/ui/shell/live';

type State = { on: boolean; waiting: { count: number; from: string | null; to: string | null } };

/**
 * Documents → "Manual": on, what is uploaded goes to the Ledger only and a person takes it to Books from there. It is the
 * Ledger page's "Auto to Books" switch seen from the other side (Manual on = Auto off).
 */
export function ManualBooks({ clientId, canManage }: { clientId: string; canManage: boolean }) {
  const toast = useToast();
  const [s, setS] = React.useState<State | null>(null);
  const [busy, setBusy] = React.useState(false);
  const load = React.useCallback(() => api<State>(`/api/clients/${clientId}/books-auto`).then(setS, () => undefined), [clientId]);
  React.useEffect(() => void load(), [load]);
  useLive((e) => {
    if ((e.type === 'document' || e.type === 'books') && 'clientId' in e && e.clientId === clientId) void load();
  });
  if (!s) return null;
  const manual = !s.on;
  async function set(next: boolean) {
    setBusy(true);
    try {
      await api(`/api/clients/${clientId}/books-auto`, { json: { on: !next } });
      toast({ text: next ? 'Manual is on: new entries stay in the Ledger until you copy them to Books' : 'Manual is off: entries go to Books by themselves' });
      await load();
    } catch (e) {
      toast({ text: (e as Error).message, tone: 'bad' });
    } finally {
      setBusy(false);
    }
  }
  const { count, from, to } = s.waiting;
  return (
    <div className="mr-auto flex flex-wrap items-center gap-x-4 gap-y-1" data-testid="manual-books">
      <Switch id="manual-books" label="Manual" checked={manual} disabled={busy || !canManage} onCheckedChange={(v) => void set(v)} />
      <span className="text-[13px] text-text-3">
        {manual ? 'Uploads go to the Ledger only.' : 'Uploads go to the Ledger and Books.'}
        {manual && count ? (
          <> {count} {count === 1 ? 'entry' : 'entries'} not in Books yet. <Link className="font-medium text-gold underline-offset-2 hover:underline" href={`/ledger/${clientId}?from=${from}&to=${to}`}>Open Ledger to copy</Link></>
        ) : null}
      </span>
    </div>
  );
}
