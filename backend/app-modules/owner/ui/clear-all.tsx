'use client';
import * as React from 'react';
import { Trash2 } from 'lucide-react';
import { Button, Dialog, useToast } from '@ledgerlens/ui';
import { api } from '../../shared/ui/fetch';

/** Send page: a fresh start. Everything sent, the entries, questions, vouchers and reports go in one step. Asks first. */
export function ClearAll({ onCleared }: { onCleared: () => void }) {
  const toast = useToast();
  const [open, setOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  const close = () => { if (!busy) { setOpen(false); setErr(null); } };
  const go = async () => {
    setErr(null);
    setBusy(true);
    try {
      await api('/api/my/sends', { method: 'DELETE' });
      onCleared();
      toast({ text: 'Everything is cleared. You can start fresh.' });
      setOpen(false);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button variant="ghost" size="sm" onClick={() => setOpen(true)}><Trash2 size={15} /> Clear all</Button>
      <Dialog open={open} onOpenChange={(o) => { if (!o) close(); }} title="Clear everything and start fresh?"
        footer={<><Button variant="ghost" onClick={close} disabled={busy}>Cancel</Button><Button variant="danger" onClick={go} loading={busy} disabled={busy}>Clear all</Button></>}>
        <p className="text-sm font-medium">All your books will be empty.</p>
        <p className="mt-2 text-sm text-text-2">Every photo, file and message, all entries, questions, vouchers, orders, bank accounts, opening balances and reports are deleted for good, including what you typed or edited yourself. Only your login and Settings stay. This cannot be undone.</p>
        {err ? <p role="alert" className="mt-3 text-sm text-bad">{err}</p> : null}
      </Dialog>
    </>
  );
}
