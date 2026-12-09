'use client';
import * as React from 'react';
import { Button, Dialog, Field, Input, useToast } from '@ledgerlens/ui';
import { api } from '../../shared/ui/fetch';
import { inr } from '../../shared/ui/format';
import { parseAmountInput, type BookAccount } from '@ledgerlens/core/books-model';

const todayIst = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

/**
 * Opening balance for one account: the amount on a day. Entries before that day are treated as already inside it.
 * For Cash this is the cash in hand; it cannot be below zero.
 */
export function OpeningDialog({ account, onClose, onSaved }: { account: BookAccount; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const cash = account.kind === 'cash';
  const [amount, setAmount] = React.useState(account.openingSource === 'account' && account.openingPaise ? String(account.openingPaise / 100) : '');
  const [date, setDate] = React.useState(account.openingSince ?? '');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const zero = amount.trim() === '' || /^0+(\.0+)?$/.test(amount.replace(/[₹,\s]/g, ''));
  const paise = zero ? 0 : parseAmountInput(amount);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (paise == null) return setError(cash ? 'Enter the cash in hand in rupees, for example 5,000' : 'Enter the balance in rupees, for example 25,000');
    if (!date) return setError('Pick the day this balance is for');
    setBusy(true);
    setError(null);
    try {
      await api(`/api/bank-accounts/${account.id}`, { method: 'PATCH', json: { openingBalancePaise: paise, openingDate: date } });
      toast({ text: `Opening ${cash ? 'cash in hand' : 'balance'} set: ${inr(paise)}` });
      onSaved();
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={cash ? 'Opening cash in hand' : `Opening balance · ${account.label}`}
      description={cash ? 'How much cash the client had on a day. Cash entries before that day are already inside this amount.' : 'The balance on a day, as per the passbook or statement. Entries before that day are already inside it.'}
    >
      <form className="flex flex-col gap-4" onSubmit={save} noValidate>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="On" htmlFor="op-date">
            <Input id="op-date" type="date" required className="h-11" value={date} max={todayIst()} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label="Amount (₹)" htmlFor="op-amount" hint={paise != null ? inr(paise) : 'Rupees, e.g. 5,000'} error={amount && paise == null ? 'Not a valid amount' : undefined}>
            <Input id="op-amount" inputMode="decimal" autoComplete="off" placeholder="0.00" className="num h-11" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </Field>
        </div>
        {error ? <p role="alert" className="text-[13px] text-bad">{error}</p> : null}
        <div className="flex flex-wrap justify-end gap-2 pt-1">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="accent" loading={busy}>Save</Button>
        </div>
      </form>
    </Dialog>
  );
}
