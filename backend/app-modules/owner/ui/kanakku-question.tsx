'use client';
import * as React from 'react';
import { CheckCircle2 } from 'lucide-react';
import { Button, Card, Field, Input, Select, useToast } from '@ledgerlens/ui';
import { api } from '../../shared/ui/fetch';
import type { KanakkuAsk } from '../server/kanakku';

/** User login · Questions: something Kanakku sent that only the user can settle, each with its few answers. */
export function KanakkuQuestionCard({ q, onDone }: { q: KanakkuAsk; onDone: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = React.useState<string | null>(null);
  const [err, setErr] = React.useState<string | null>(null);
  const answer = async (choice: string, more: object = {}) => {
    setBusy(choice);
    setErr(null);
    try {
      await api(`/api/my/kanakku/questions/${q.id}`, { json: { choice, ...more } });
      toast({ text: 'Thanks — saved' });
      onDone();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  return (
    <Card className="p-5">
      <p className="text-[13px] text-text-3">From Kanakku</p>
      <p className="mt-1 break-words text-[15px] font-medium">{q.title}</p>
      {q.detail ? <p className="mt-1 break-words text-[13px] text-text-2">{q.detail}</p> : null}
      {q.paid ? (
        <form
          className="mt-3 grid gap-3 sm:grid-cols-3"
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget), paise = Math.round(Number(String(f.get('amount')).replace(/,/g, '')) * 100);
            if (!f.get('account')) return setErr('Choose how it was paid');
            if (!Number.isFinite(paise) || paise <= 0) return setErr('Enter the amount');
            void answer('paid', { date: f.get('date'), amountPaise: paise, accountId: f.get('account') });
          }}
        >
          <Field label="Paid on" htmlFor={`kd-${q.id}`}><Input id={`kd-${q.id}`} name="date" type="date" required /></Field>
          <Field label="Amount (₹)" htmlFor={`ka-${q.id}`}><Input id={`ka-${q.id}`} name="amount" inputMode="decimal" required defaultValue={q.paid.amountPaise / 100} /></Field>
          <Field label="Received in" htmlFor={`kb-${q.id}`}>
            <Select id={`kb-${q.id}`} name="account" defaultValue="">
              <option value="" disabled>Choose</option>
              {q.paid.accounts.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
            </Select>
          </Field>
          <div className="flex flex-wrap justify-end gap-2 sm:col-span-3">
            {q.choices.map((c) => <Button key={c.value} type="button" variant="ghost" disabled={!!busy} loading={busy === c.value} onClick={() => answer(c.value)}>{c.label}</Button>)}
            <Button type="submit" variant="primary" disabled={!!busy} loading={busy === 'paid'}><CheckCircle2 size={16} /> Save</Button>
          </div>
        </form>
      ) : (
        <div className="mt-4 flex flex-wrap gap-2">
          {q.choices.map((c) => (
            <Button key={c.value} variant={c.main ? 'primary' : 'secondary'} className="h-auto min-h-10 max-w-full whitespace-normal py-2 text-left" disabled={!!busy} loading={busy === c.value} onClick={() => answer(c.value)}>{c.label}</Button>
          ))}
        </div>
      )}
      {err ? <p role="alert" className="mt-3 text-sm text-bad">{err}</p> : null}
    </Card>
  );
}
