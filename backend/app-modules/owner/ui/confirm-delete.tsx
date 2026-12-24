'use client';
import * as React from 'react';
import { Button, Dialog, useToast } from '@ledgerlens/ui';
import { api } from '../../shared/ui/fetch';

/** Asks before something is deleted, then deletes it. `target` null: closed. */
export function ConfirmDelete({ target, onClose, onDeleted }: { target: { url: string; title: string; what: string; note: string } | null; onClose: () => void; onDeleted: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  const close = () => { if (!busy) { setErr(null); onClose(); } };
  const go = async () => {
    if (!target) return;
    setBusy(true);
    setErr(null);
    try {
      await api(target.url, { method: 'DELETE' });
      toast({ text: 'Deleted' });
      onClose();
      onDeleted();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={!!target} onOpenChange={(o) => { if (!o) close(); }} title={target?.title ?? 'Delete?'}
      footer={<><Button variant="ghost" onClick={close} disabled={busy}>Cancel</Button><Button variant="danger" onClick={go} loading={busy} disabled={busy}>Delete</Button></>}>
      <p className="break-words text-sm font-medium">{target?.what}</p>
      <p className="mt-2 text-sm text-text-2">{target?.note}</p>
      {err ? <p role="alert" className="mt-3 text-sm text-bad">{err}</p> : null}
    </Dialog>
  );
}
