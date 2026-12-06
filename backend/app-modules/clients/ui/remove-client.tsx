'use client';
import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Trash2 } from 'lucide-react';
import { Button, Dialog, useToast } from '@ledgerlens/ui';
import { api } from '../../shared/ui/fetch';

/**
 * Removes a client from the active list (archives it) and unmaps its WhatsApp groups so capture for them stops.
 * Past ledger entries, statements and exports are kept for the audit trail.
 */
export function RemoveClientButton({ id, name, groups, redirectTo, label }: { id: string; name: string; groups: number; redirectTo?: string; label?: string }) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  async function remove() {
    setBusy(true);
    try {
      await api(`/api/clients/${id}`, { method: 'PATCH', json: { archived: true } });
      setOpen(false);
      toast({ text: `${name} removed` });
      if (redirectTo) router.push(redirectTo);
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
      title={`Remove ${name}?`}
      trigger={
        label ? (
          <Button type="button" variant="danger">{label}</Button>
        ) : (
          <Button type="button" size="sm" variant="ghost" aria-label={`Remove ${name}`} title="Remove client">
            <Trash2 size={15} strokeWidth={1.5} />
          </Button>
        )
      }
    >
      <div className="flex flex-col gap-4 text-sm text-text-2">
        <ul className="list-disc space-y-1 pl-5">
          <li>The client disappears from Clients and from client pickers.</li>
          <li>
            {groups === 1 ? 'Its WhatsApp group is' : `Its ${groups} WhatsApp groups are`} unmapped — new screenshots from{' '}
            {groups === 1 ? 'it' : 'them'} are no longer captured. You can map {groups === 1 ? 'it' : 'them'} to another client on Map groups.
          </li>
          <li>Past ledger entries, bank statements and exports are kept for the audit trail.</li>
        </ul>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
          <Button type="button" variant="danger" loading={busy} onClick={remove}>Remove client</Button>
        </div>
      </div>
    </Dialog>
  );
}
