'use client';
import * as React from 'react';
import { Trash2 } from 'lucide-react';
import { Button, Dialog, useToast } from '@ledgerlens/ui';
import { api } from '../../shared/ui/fetch';

type Item = { id: string; what: string };

/** Send page: deletes everything the user ever sent, one after another, each just as its own bin does. Asks first. */
export function ClearAll({ count, onCleared }: { count: number; onCleared: () => void }) {
  const toast = useToast();
  const [open, setOpen] = React.useState(false);
  const [at, setAt] = React.useState<{ n: number; of: number } | null>(null);
  const [left, setLeft] = React.useState<{ what: string; why: string }[]>([]);
  const [err, setErr] = React.useState<string | null>(null);
  const close = () => { if (!at) { setOpen(false); setLeft([]); setErr(null); } };
  const go = async () => {
    setErr(null);
    setLeft([]);
    setAt({ n: 0, of: count });
    try {
      const { items } = await api<{ items: Item[] }>('/api/my/sends?all=1');
      const kept: { what: string; why: string }[] = [];
      for (const [i, it] of items.entries()) {
        setAt({ n: i + 1, of: items.length });
        try {
          await api(`/api/my/sends/${it.id}`, { method: 'DELETE' });
        } catch (e) {
          kept.push({ what: it.what || 'What you sent', why: (e as Error).message });
        }
      }
      onCleared();
      if (kept.length) setLeft(kept);
      else {
        toast({ text: 'Everything you sent is deleted' });
        setOpen(false);
      }
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setAt(null);
    }
  };
  if (!count && !open) return null;
  return (
    <>
      <Button variant="ghost" size="sm" onClick={() => setOpen(true)}><Trash2 size={15} /> Clear all</Button>
      <Dialog open={open} onOpenChange={(o) => { if (!o) close(); }} title="Delete everything you sent?"
        footer={<><Button variant="ghost" onClick={close} disabled={!!at}>{left.length ? 'Close' : 'Cancel'}</Button>{left.length ? null : <Button variant="danger" onClick={go} loading={!!at} disabled={!!at}>Delete all</Button>}</>}>
        {left.length ? (
          <>
            <p className="text-sm font-medium">{left.length === 1 ? '1 item could not be deleted:' : `${left.length} items could not be deleted:`}</p>
            <ul className="mt-2 flex max-h-60 flex-col gap-2 overflow-auto text-sm text-text-2">{left.map((l, i) => <li key={i} className="break-words"><b>{l.what}</b>: {l.why}</li>)}</ul>
          </>
        ) : (
          <>
            <p className="text-sm font-medium">{count === 1 ? '1 item' : `All ${count} items`} on this page</p>
            <p className="mt-2 text-sm text-text-2">Every photo, file and message is deleted for good, with the entries, vouchers and opening balances that came from them. Your reports will change. This cannot be undone.</p>
          </>
        )}
        {at ? <p role="status" className="mt-3 text-sm text-text-2">Deleting {at.n} of {at.of}… keep this page open.</p> : null}
        {err ? <p role="alert" className="mt-3 text-sm text-bad">{err}</p> : null}
      </Dialog>
    </>
  );
}
