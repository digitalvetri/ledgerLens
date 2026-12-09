'use client';
import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Plus } from 'lucide-react';
import { Button, Dialog, Field, Input, useToast } from '@ledgerlens/ui';
import { api } from '../../shared/ui/fetch';

export function NewClientButton() {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  // The top bar's "Create → New client" links to /clients?new=1: open the dialog, then tidy the URL.
  React.useEffect(() => {
    const u = new URL(window.location.href);
    if (u.searchParams.get('new') !== '1') return;
    setOpen(true);
    u.searchParams.delete('new');
    window.history.replaceState(null, '', u.pathname + u.search);
  }, []);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    setErr(null);
    try {
      const r = await api<{ id: string }>('/api/clients', { json: { name: f.get('name'), code: f.get('code'), gstin: f.get('gstin') } });
      setOpen(false);
      toast({ text: 'Client created' });
      router.push(`/clients/${r.id}`);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      title="New client"
      trigger={<Button variant="accent"><Plus size={16} /> Client</Button>}
    >
      <form onSubmit={submit} className="flex flex-col gap-4" id="new-client">
        <Field label="Client name" htmlFor="c-name"><Input id="c-name" name="name" required minLength={2} autoFocus /></Field>
        <Field label="Code (optional)" htmlFor="c-code"><Input id="c-code" name="code" /></Field>
        <Field label="GSTIN (optional)" htmlFor="c-gstin"><Input id="c-gstin" name="gstin" className="uppercase" maxLength={15} /></Field>
        {err ? <p role="alert" className="text-sm text-bad">{err}</p> : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
          <Button type="submit" variant="primary" loading={busy}>Create client</Button>
        </div>
      </form>
    </Dialog>
  );
}
