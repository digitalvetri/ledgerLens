'use client';
import * as React from 'react';
import { Button, Card, Field, Select, useToast } from '@ledgerlens/ui';
import { api } from '../../shared/ui/fetch';

type Gst = 'regular' | 'composition' | 'unregistered' | '';

/** Client settings → what kind of business it is: decides how Books treats GST on bills and money from customers. */
export function ClientBusinessType({ clientId }: { clientId: string }) {
  const toast = useToast();
  const [saved, setSaved] = React.useState<{ gst: Gst; invoices: boolean } | null>(null);
  const [hasGstin, setHasGstin] = React.useState(false);
  const [gst, setGst] = React.useState<Gst>('');
  const [invoices, setInvoices] = React.useState(true);
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => {
    api<{ gst_registration: Gst | null; has_gstin: boolean; issues_invoices: boolean }>(`/api/clients/${clientId}/books-settings`)
      .then((r) => {
        const g = r.gst_registration ?? '';
        setSaved({ gst: g, invoices: r.issues_invoices });
        setGst(g);
        setInvoices(r.issues_invoices);
        setHasGstin(r.has_gstin);
      })
      .catch((e) => toast({ text: (e as Error).message, tone: 'bad' }));
  }, [clientId, toast]);
  const dirty = !!saved && (gst !== saved.gst || invoices !== saved.invoices);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api(`/api/clients/${clientId}/books-settings`, { method: 'PUT', json: { gst_registration: gst || null, issues_invoices: invoices } });
      setSaved({ gst, invoices });
      toast({ text: 'Saved. Books follow it from the next sync.', tone: 'ok' });
    } catch (err) {
      toast({ text: (err as Error).message, tone: 'bad' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card className="mt-5 max-w-xl p-5">
      <h2 className="text-base font-semibold">Business type</h2>
      <p className="mt-1 text-[13px] text-text-3">How Books treats GST on bills, and money received from customers.</p>
      <form onSubmit={save} className="mt-4 flex flex-col gap-4">
        <Field label="GST" htmlFor="gst_registration">
          <Select id="gst_registration" value={gst} disabled={!saved} onChange={(e) => setGst(e.target.value as Gst)}>
            <option value="">Not set{hasGstin ? ' (has a GSTIN: registered)' : ''}</option>
            <option value="regular">Registered</option>
            <option value="composition">Composition scheme</option>
            <option value="unregistered">Not registered</option>
          </Select>
        </Field>
        {gst === 'composition' || gst === 'unregistered' ? <p className="-mt-2 text-[13px] text-text-3">GST paid on bills is added to the cost. No input GST is claimed.</p> : null}
        <Field label="Sales invoices" htmlFor="issues_invoices">
          <Select id="issues_invoices" value={invoices ? 'yes' : 'no'} disabled={!saved} onChange={(e) => setInvoices(e.target.value === 'yes')}>
            <option value="yes">Gives sales invoices</option>
            <option value="no">Does not give sales invoices</option>
          </Select>
        </Field>
        {!invoices ? <p className="-mt-2 text-[13px] text-text-3">Money received from customers is counted as income (Sales). What a customer still owed is settled first.</p> : null}
        <div className="flex justify-end">
          <Button type="submit" variant="primary" disabled={!dirty} loading={busy}>Save</Button>
        </div>
      </form>
    </Card>
  );
}
