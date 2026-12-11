'use client';
import * as React from 'react';
import { Button, Field, Select, useToast } from '@ledgerlens/ui';
import type { TxnDTO } from '../server/transactions';
import { api } from '../../shared/ui/fetch';

type Account = { id: string; kind: string; bankName: string; accountMasked: string | null; calledAs: string | null; accountType: string | null; archived: boolean };
export const accountText = (a: Pick<Account, 'bankName' | 'accountMasked' | 'calledAs' | 'accountType'>) =>
  [`${a.bankName}${a.accountMasked ? ` ${a.accountMasked}` : ''}`, a.calledAs || (a.accountType === 'savings' ? 'Savings' : a.accountType === 'current' ? 'Current' : '')].filter(Boolean).join(' — ');

/** "Which bank account?": the client moved money between its own accounts; a person picks which ones. */
export function OwnMovePanel({ t, onDone }: { t: TxnDTO; onDone: () => void }) {
  const toast = useToast();
  const [accounts, setAccounts] = React.useState<Account[] | null>(null);
  const [from, setFrom] = React.useState(t.ownMove?.from ?? '');
  const [to, setTo] = React.useState(t.ownMove?.to ?? '');
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => {
    if (!t.clientId) return;
    api<{ accounts: Account[] }>(`/api/bank-accounts?clientId=${t.clientId}`)
      .then((r) => setAccounts(r.accounts.filter((a) => a.kind === 'bank' && !a.archived)))
      .catch((e) => toast({ text: (e as Error).message, tone: 'bad' }));
  }, [t.clientId, toast]);
  async function save() {
    setBusy(true);
    try {
      const r = await api<{ posted: boolean }>(`/api/transactions/${t.id}/own-move`, { json: { from, to } });
      toast({ text: r.posted ? 'Saved — it will post to Books as a Contra' : 'Saved — another person must approve it' });
      onDone();
    } catch (e) {
      toast({ text: (e as Error).message, tone: 'bad' });
    } finally {
      setBusy(false);
    }
  }
  const options = (
    <>
      <option value="">Choose…</option>
      {(accounts ?? []).map((a) => <option key={a.id} value={a.id}>{accountText(a)}</option>)}
      <option value="cash">Cash</option>
    </>
  );
  return (
    <section className="flex flex-col gap-3 rounded-[var(--radius-sm)] border border-line p-3">
      <h3 className="micro">Which bank account?</h3>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Money went out of" htmlFor="om-from"><Select id="om-from" value={from} onChange={(e) => setFrom(e.target.value)}>{options}</Select></Field>
        <Field label="Money went into" htmlFor="om-to"><Select id="om-to" value={to} onChange={(e) => setTo(e.target.value)}>{options}</Select></Field>
      </div>
      <p className="text-[12px] text-text-3">Account not in the list? Add it in the client&apos;s Settings → Bank accounts.</p>
      <div><Button variant="primary" disabled={!from || !to || from === to || !accounts} loading={busy} onClick={save}>Save</Button></div>
    </section>
  );
}
