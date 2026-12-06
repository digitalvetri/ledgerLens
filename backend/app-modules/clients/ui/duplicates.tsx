'use client';
import * as React from 'react';
import { useRouter } from 'next/navigation';
import { CopyX, RotateCcw, ScanSearch } from 'lucide-react';
import { Button, Dialog, Tabs, useToast } from '@ledgerlens/ui';
import { api } from '../../shared/ui/fetch';

/** All / Duplicates / Removed switcher; the view lives in the URL (?view=) so the server renders it. */
export function ClientsViewTabs({ view, counts }: { view: string; counts: { all: number; duplicates: number; removed: number } }) {
  const router = useRouter();
  return (
    <Tabs
      className="mb-4"
      value={view}
      onValueChange={(v) => router.push(v === 'all' ? '/clients' : `/clients?view=${v}`)}
      tabs={[
        { value: 'all', label: `All (${counts.all})` },
        { value: 'duplicates', label: <span className={counts.duplicates ? 'text-warn' : ''}>Duplicates ({counts.duplicates})</span> },
        { value: 'removed', label: `Removed (${counts.removed})` },
      ]}
    />
  );
}

/** "Check for duplicates": runs the check now and shows what it found on the Duplicates tab. */
export function CheckDuplicatesButton() {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = React.useState(false);
  async function check() {
    setBusy(true);
    try {
      const r = await api<{ exactSets: number; copies: number; possibleSets: number }>('/api/clients/duplicates');
      const parts = [
        r.copies ? `${r.copies} duplicate cop${r.copies === 1 ? 'y' : 'ies'}` : '',
        r.possibleSets ? `${r.possibleSets} possible duplicate${r.possibleSets === 1 ? '' : 's'} to check` : '',
      ].filter(Boolean);
      toast({ text: parts.length ? `Found ${parts.join(' and ')}` : 'No duplicates found', tone: parts.length ? 'info' : 'ok' });
      router.push('/clients?view=duplicates');
      router.refresh();
    } catch (e) {
      toast({ text: (e as Error).message, tone: 'bad' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Button variant="secondary" className="min-h-11" loading={busy} onClick={check}>
      <ScanSearch size={16} strokeWidth={1.5} /> Check for duplicates
    </Button>
  );
}

/** Keeps one client per name and removes the other copies; then shows them on the Removed tab. */
export function RemoveDuplicateClientsButton({ copies, names }: { copies: number; names: number }) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  async function remove() {
    setBusy(true);
    try {
      const r = await api<{ removed: { id: string }[] }>('/api/clients/duplicates', { method: 'POST' });
      setOpen(false);
      toast({ text: r.removed.length ? `Removed ${r.removed.length} duplicate client${r.removed.length > 1 ? 's' : ''}` : 'No duplicates to remove' });
      router.push('/clients?view=removed');
      router.refresh();
    } catch (e) {
      toast({ text: (e as Error).message, tone: 'bad' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      title={`Remove ${copies} duplicate client${copies > 1 ? 's' : ''}?`}
      trigger={<Button variant="danger"><CopyX size={16} strokeWidth={1.5} /> Remove duplicates ({copies})</Button>}
    >
      <div className="flex flex-col gap-4 text-sm text-text-2">
        <p>
          {names} client name{names > 1 ? 's appear' : ' appears'} more than once. For each one, the copy marked <strong>Keep</strong> stays and the
          other {copies > 1 ? 'copies are' : 'copy is'} removed.
        </p>
        <ul className="list-disc space-y-1 pl-5">
          <li>WhatsApp groups of removed copies are unmapped and <strong>no longer read</strong>.</li>
          <li>Their past ledger entries are kept for the audit trail.</li>
          <li>Removed clients are listed on the Removed tab and can be restored.</li>
        </ul>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
          <Button type="button" variant="danger" loading={busy} onClick={remove}>Remove duplicates</Button>
        </div>
      </div>
    </Dialog>
  );
}

/** Puts a removed client back on the active list (its groups stay unmapped until mapped again). */
export function RestoreClientButton({ id, name }: { id: string; name: string }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = React.useState(false);
  async function restore() {
    setBusy(true);
    try {
      await api(`/api/clients/${id}`, { method: 'PATCH', json: { archived: false } });
      toast({ text: `${name} restored — map its WhatsApp group again to resume capture` });
      router.refresh();
    } catch (e) {
      toast({ text: (e as Error).message, tone: 'bad' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Button size="sm" variant="ghost" loading={busy} onClick={restore}>
      <RotateCcw size={14} strokeWidth={1.5} /> Restore
    </Button>
  );
}
