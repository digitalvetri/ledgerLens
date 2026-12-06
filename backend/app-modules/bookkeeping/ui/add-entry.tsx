'use client';
import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Button, Dialog, Field, Input, Segmented, Select, useToast } from '@ledgerlens/ui';
import { api } from '../../shared/ui/fetch';
import { inr } from '../../shared/ui/format';
import { parseAmountInput, type BookAccount } from '@ledgerlens/core/books-model';
import { PartyNameList, usePartyNames } from './party-names';

const todayIst = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

type Mode = 'out' | 'in' | 'transfer';

/**
 * "Add entry" (manual): date, amount, Money in / Money out, party, paid via, note — or Bank ↔ Cash: cash withdrawn
 * from or deposited in a bank account, written in both books and not counted as money in or out.
 */
export function AddEntryDialog({ open, onOpenChange, clientId, accounts, defaultAccountId, initialMode, onAdded }: { open: boolean; onOpenChange: (o: boolean) => void; clientId: string; accounts: BookAccount[]; defaultAccountId?: string | null; initialMode?: Mode; onAdded?: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const banks = accounts.filter((a) => a.kind === 'bank' && !a.archived);
  const [date, setDate] = React.useState(todayIst);
  const [amount, setAmount] = React.useState('');
  const [dir, setDir] = React.useState<Mode>(initialMode ?? 'out');
  const [kind, setKind] = React.useState<'withdrawal' | 'deposit'>('withdrawal');
  const [bank, setBank] = React.useState('');
  const [party, setParty] = React.useState('');
  const partyNames = usePartyNames(open ? clientId : null);
  const [account, setAccount] = React.useState(defaultAccountId ?? '');
  const [note, setNote] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const paise = parseAmountInput(amount);

  React.useEffect(() => {
    if (!open) return;
    setAccount(defaultAccountId ?? '');
    if (initialMode) setDir(initialMode);
    setBank((b) => b || (banks.length === 1 ? banks[0]!.id : ''));
    setError(null);
  }, [open, defaultAccountId, initialMode]); // eslint-disable-line react-hooks/exhaustive-deps

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!paise) {
      setError('Enter the amount in rupees, for example 1,250 or 1250.50');
      return;
    }
    if (dir === 'transfer' && !bank) {
      setError('Pick the bank account');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (dir === 'transfer') {
        await api('/api/entries/transfer', { json: { clientId, kind, bankAccountId: bank, amountPaise: paise, date, note: note.trim() || null } });
        toast({ text: `${kind === 'withdrawal' ? 'Cash withdrawn' : 'Cash deposited'}: ${inr(paise)} — added to the bank and cash books` });
      } else {
        await api('/api/entries', { json: { clientId, date, amountPaise: paise, direction: dir, partyName: party.trim() || null, accountId: account || null, note: note.trim() || null } });
        toast({ text: `Entry added: ${dir === 'in' ? 'Money in' : 'Money out'} ${inr(paise)}` });
      }
      setAmount('');
      setParty('');
      setNote('');
      onOpenChange(false);
      onAdded?.();
      router.refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Add entry" description="For a payment with no screenshot, bill or message — for example cash handed over.">
      <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
        <Segmented
          label="Money in, money out, or between bank and cash"
          value={dir}
          onChange={setDir}
          options={[
            { value: 'out', label: 'Money out' },
            { value: 'in', label: 'Money in' },
            ...(banks.length ? [{ value: 'transfer' as const, label: 'Bank ↔ Cash' }] : []),
          ]}
        />
        {dir === 'transfer' ? (
          <Segmented
            label="Which way"
            value={kind}
            onChange={setKind}
            options={[
              { value: 'withdrawal', label: 'Cash withdrawn from bank' },
              { value: 'deposit', label: 'Cash deposited in bank' },
            ]}
          />
        ) : null}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Date" htmlFor="ae-date">
            <Input id="ae-date" type="date" required className="h-11" value={date} max={todayIst()} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label="Amount (₹)" htmlFor="ae-amount" hint={paise ? inr(paise) : 'Rupees, e.g. 1,250.50'} error={amount && !paise ? 'Not a valid amount' : undefined}>
            <Input id="ae-amount" inputMode="decimal" autoComplete="off" placeholder="0.00" className="num h-11" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </Field>
        </div>
        {dir === 'transfer' ? (
          <Field label="Bank account" htmlFor="ae-bank" hint={kind === 'withdrawal' ? 'Money out of this bank, cash in hand goes up.' : 'Cash in hand goes down, money into this bank.'}>
            <Select id="ae-bank" className="h-11" value={bank} onChange={(e) => setBank(e.target.value)}>
              <option value="">Pick the bank account</option>
              {banks.map((a) => (
                <option key={a.id} value={a.id}>{a.label}</option>
              ))}
            </Select>
          </Field>
        ) : (
          <>
            <Field label={dir === 'in' ? 'Received from' : 'Paid to'} htmlFor="ae-party">
              <PartyNameList id="ae-party-ledgers" names={partyNames} />
              <Input id="ae-party" list="ae-party-ledgers" autoComplete="off" className="h-11" maxLength={200} placeholder="Name of the person or shop" value={party} onChange={(e) => setParty(e.target.value)} />
            </Field>
            <Field label="Paid via" htmlFor="ae-account" hint="Which bank account or cash. Leave as Not known yet if unsure.">
              <Select id="ae-account" className="h-11" value={account} onChange={(e) => setAccount(e.target.value)}>
                <option value="">Not known yet</option>
                {accounts.filter((a) => !a.archived).map((a) => (
                  <option key={a.id} value={a.id}>{a.label}</option>
                ))}
              </Select>
            </Field>
          </>
        )}
        <Field label="Note" htmlFor="ae-note">
          <Input id="ae-note" className="h-11" maxLength={500} placeholder="What it was for (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        {error ? <p role="alert" className="text-[13px] text-bad">{error}</p> : null}
        <div className="flex flex-wrap justify-end gap-2 pt-1">
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button type="submit" variant="accent" loading={busy}>Add entry</Button>
        </div>
      </form>
    </Dialog>
  );
}
