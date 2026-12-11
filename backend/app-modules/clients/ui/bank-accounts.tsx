'use client';
import * as React from 'react';
import { Button, Card, Field, Input, Select, useToast } from '@ledgerlens/ui';
import { api } from '../../shared/ui/fetch';

type Account = { id: string; kind: string; bankName: string; accountMasked: string | null; accountType: 'current' | 'savings' | null; calledAs: string | null; archived: boolean };

/** Client settings → the client's bank accounts: each one's type and what the client calls it in messages; add one. */
export function ClientBankAccounts({ clientId }: { clientId: string }) {
  const toast = useToast();
  const [list, setList] = React.useState<Account[] | null>(null);
  const load = React.useCallback(
    () => api<{ accounts: Account[] }>(`/api/bank-accounts?clientId=${clientId}`).then((r) => setList(r.accounts.filter((a) => a.kind === 'bank' && !a.archived))).catch((e) => toast({ text: (e as Error).message, tone: 'bad' })),
    [clientId, toast],
  );
  React.useEffect(() => void load(), [load]);
  return (
    <Card className="mt-5 max-w-xl p-5">
      <h2 className="text-base font-semibold">Bank accounts</h2>
      <p className="mt-1 text-[13px] text-text-3">Used to read messages like &ldquo;sent 5000 from shop account to savings account&rdquo;.</p>
      <ul className="mt-4 flex flex-col gap-4">
        {list === null ? <li className="text-sm text-text-3">Loading…</li> : !list.length ? <li className="text-sm text-text-3">No bank accounts yet.</li> : null}
        {(list ?? []).map((a) => <AccountRow key={a.id} a={a} onSaved={load} />)}
      </ul>
      <AddAccount clientId={clientId} onAdded={load} />
    </Card>
  );
}

function TypeSelect({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  return (
    <Select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">Not set</option>
      <option value="savings">Savings</option>
      <option value="current">Current</option>
    </Select>
  );
}

function AccountRow({ a, onSaved }: { a: Account; onSaved: () => void }) {
  const toast = useToast();
  const [type, setType] = React.useState<string>(a.accountType ?? '');
  const [name, setName] = React.useState(a.calledAs ?? '');
  const [busy, setBusy] = React.useState(false);
  const dirty = type !== (a.accountType ?? '') || name.trim() !== (a.calledAs ?? '');
  async function save() {
    setBusy(true);
    try {
      await api(`/api/bank-accounts/${a.id}`, { method: 'PATCH', json: { accountType: type || null, calledAs: name.trim() || null } });
      toast({ text: 'Saved', tone: 'ok' });
      onSaved();
    } catch (e) {
      toast({ text: (e as Error).message, tone: 'bad' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <li className="border-t border-line pt-4">
      <div className="mb-2 text-sm font-medium">{a.bankName} <span className="num text-text-3">{a.accountMasked}</span></div>
      <div className="grid items-end gap-3 sm:grid-cols-[1fr_1.4fr_auto]">
        <Field label="Type" htmlFor={`ba-t-${a.id}`}><TypeSelect id={`ba-t-${a.id}`} value={type} onChange={setType} /></Field>
        <Field label="Client calls it" htmlFor={`ba-n-${a.id}`}><Input id={`ba-n-${a.id}`} value={name} maxLength={60} placeholder="e.g. Shop" onChange={(e) => setName(e.target.value)} /></Field>
        <Button type="button" variant="secondary" disabled={!dirty} loading={busy} onClick={save}>Save</Button>
      </div>
    </li>
  );
}

function AddAccount({ clientId, onAdded }: { clientId: string; onAdded: () => void }) {
  const toast = useToast();
  const empty = { bank: '', digits: '', type: '', name: '' };
  const [open, setOpen] = React.useState(false);
  const [f, setF] = React.useState(empty);
  const [busy, setBusy] = React.useState(false);
  const digits = f.digits.replace(/\D/g, '');
  async function add() {
    setBusy(true);
    try {
      await api('/api/bank-accounts', { json: { clientId, bankName: f.bank.trim(), accountMasked: `XX${digits.slice(-4)}`, accountType: f.type || null, calledAs: f.name.trim() || null } });
      toast({ text: 'Bank account added', tone: 'ok' });
      setF(empty);
      setOpen(false);
      onAdded();
    } catch (e) {
      toast({ text: (e as Error).message, tone: 'bad' });
    } finally {
      setBusy(false);
    }
  }
  if (!open) return <Button type="button" variant="secondary" className="mt-5" onClick={() => setOpen(true)}>Add bank account</Button>;
  return (
    <div className="mt-5 grid gap-3 border-t border-line pt-4 sm:grid-cols-2">
      <Field label="Bank name" htmlFor="ba-bank"><Input id="ba-bank" value={f.bank} maxLength={80} placeholder="e.g. Canara Bank" onChange={(e) => setF({ ...f, bank: e.target.value })} /></Field>
      <Field label="Account number (last 4 digits)" htmlFor="ba-digits"><Input id="ba-digits" inputMode="numeric" value={f.digits} maxLength={20} onChange={(e) => setF({ ...f, digits: e.target.value })} /></Field>
      <Field label="Type" htmlFor="ba-type"><TypeSelect id="ba-type" value={f.type} onChange={(v) => setF({ ...f, type: v })} /></Field>
      <Field label="Client calls it (optional)" htmlFor="ba-name"><Input id="ba-name" value={f.name} maxLength={60} placeholder="e.g. Shop" onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
      <div className="flex gap-2 sm:col-span-2">
        <Button type="button" variant="primary" disabled={f.bank.trim().length < 2 || digits.length < 4} loading={busy} onClick={add}>Add</Button>
        <Button type="button" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
      </div>
    </div>
  );
}
