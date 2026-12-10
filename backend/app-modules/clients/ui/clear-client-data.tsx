'use client';
import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Button, Card, Dialog, Field, Input, useToast } from '@ledgerlens/ui';
import { api } from '../../shared/ui/fetch';

type Cleared = { photos: number; documents: number; statements: number; entries: number; booksCompanies: number };

/**
 * Clear data: deletes everything this client has (photos, documents, statements, Ledger entries, Books, exports) so
 * the data can be sent again from scratch. The client, its WhatsApp groups and settings stay. Confirmed by typing
 * the client's name.
 */
export function ClearClientData({ id, name }: { id: string; name: string }) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = React.useState(false);
  const [typed, setTyped] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const ok = typed.trim().toLowerCase() === name.trim().toLowerCase();

  async function clear() {
    setBusy(true);
    try {
      const r = await api<{ cleared: Cleared }>(`/api/clients/${id}/clear`, { method: 'POST', json: { confirm: typed } });
      const c = r.cleared;
      setOpen(false);
      setTyped('');
      toast({ text: `${name} cleared: ${c.photos} photos, ${c.documents} documents, ${c.statements} statements, ${c.entries} entries, ${c.booksCompanies} Books companies deleted` });
      router.refresh();
    } catch (e) {
      toast({ text: (e as Error).message, tone: 'bad' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="max-w-xl p-5">
      <div className="flex flex-col gap-3 text-sm text-text-2">
        <h2 className="text-base font-semibold text-text">Clear all data of {name}</h2>
        <p>Deletes everything this client has, so you can send or upload it again from the start:</p>
        <ul className="list-disc space-y-1 pl-5">
          <li>WhatsApp photos and files, and Client Documents</li>
          <li>Bank statements, statement lines and bank accounts</li>
          <li>Ledger entries, with their edits and proofs</li>
          <li>Books: the company with its ledgers, vouchers, payroll and stock</li>
          <li>Exports</li>
        </ul>
        <p>The client, its WhatsApp group links and its settings stay. This cannot be undone.</p>
        <div>
          <Dialog
            open={open}
            onOpenChange={(v) => { setOpen(v); if (!v) setTyped(''); }}
            title={`Clear all data of ${name}?`}
            trigger={<Button type="button" variant="danger">Clear data</Button>}
          >
            <div className="flex flex-col gap-4 text-sm text-text-2">
              <p>Every photo, document, statement, Ledger entry and Books record of this client is deleted for good.</p>
              <Field label={`Type ${name} to confirm`} htmlFor="clear-confirm">
                <Input id="clear-confirm" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
              </Field>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
                <Button type="button" variant="danger" loading={busy} disabled={!ok} onClick={clear}>Clear data</Button>
              </div>
            </div>
          </Dialog>
        </div>
      </div>
    </Card>
  );
}
