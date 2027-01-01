'use client';
import * as React from 'react';
import { useRouter } from 'next/navigation';
import { CheckCircle2, FileText, XCircle } from 'lucide-react';
import { Amount, Button, Card, EmptyState, Field, Input, PageHeader, Segmented, useToast } from '@ledgerlens/ui';
import { istDate } from '../../shared/ui/format';
import { api } from '../../shared/ui/fetch';
import type { KanakkuAsk } from '../server/kanakku';
import type { Question } from '../server/questions';
import { KanakkuQuestionCard } from './kanakku-question';

const toDateInput = (iso: string | null) => (iso ? new Date(new Date(iso).getTime() + 5.5 * 3600_000).toISOString().slice(0, 10) : '');

/** One payment from the bank statement with no proof: only what it was for is asked. */
function BankLineCard({ q, onDone }: { q: Question; onDone: () => void }) {
  const toast = useToast();
  const [party, setParty] = React.useState('');
  const [what, setWhat] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!party.trim() && !what.trim()) return setErr('Say who it was or what it was for');
    setBusy(true);
    setErr(null);
    try {
      await api(`/api/my/questions/${q.id}`, { json: { action: 'confirm', party: party.trim() || undefined, narration: what.trim() || undefined } });
      toast({ text: 'Thanks — saved in your books' });
      onDone();
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className="p-5">
      <form onSubmit={save}>
        <p className="text-[15px] font-medium">
          {q.amountPaise != null ? <Amount paise={q.amountPaise} /> : 'An amount'} {q.direction === 'inflow' ? 'came into' : 'went out of'} your bank{q.txnAt ? <span className="text-text-3"> on {istDate(q.txnAt)}</span> : null}
        </p>
        <p className="mt-1 break-words text-[13px] text-text-2">{q.bankLine}</p>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <Field label="What was it for?" htmlFor={`w-${q.id}`}><Input id={`w-${q.id}`} placeholder="e.g. tea, rent, purchase" value={what} onChange={(e) => setWhat(e.target.value)} /></Field>
          <Field label={q.direction === 'inflow' ? 'Received from (if you know)' : 'Paid to (if you know)'} htmlFor={`p-${q.id}`}><Input id={`p-${q.id}`} value={party} onChange={(e) => setParty(e.target.value)} /></Field>
        </div>
        {err ? <p role="alert" className="mt-3 text-sm text-bad">{err}</p> : null}
        <div className="mt-4 flex justify-end"><Button type="submit" variant="primary" loading={busy} disabled={busy}><CheckCircle2 size={16} /> Save</Button></div>
      </form>
    </Card>
  );
}

function QuestionCard({ q, onDone }: { q: Question; onDone: () => void }) {
  const toast = useToast();
  const [amount, setAmount] = React.useState(q.amountPaise != null ? String(q.amountPaise / 100) : '');
  const [date, setDate] = React.useState(toDateInput(q.txnAt));
  const [dir, setDir] = React.useState<'outflow' | 'inflow'>(q.direction === 'inflow' ? 'inflow' : 'outflow');
  const [party, setParty] = React.useState(q.party ?? '');
  const [what, setWhat] = React.useState(q.narration ?? '');
  const [busy, setBusy] = React.useState<null | 'confirm' | 'ignore'>(null);
  const [err, setErr] = React.useState<string | null>(null);

  const answer = async (action: 'confirm' | 'ignore') => {
    setBusy(action);
    setErr(null);
    try {
      const paise = amount.trim() ? Math.round(Number(amount.replace(/,/g, '')) * 100) : null;
      if (action === 'confirm' && (paise == null || !Number.isFinite(paise) || paise <= 0)) throw new Error('Enter the amount');
      if (action === 'confirm' && !date) throw new Error('Enter the date');
      await api(`/api/my/questions/${q.id}`, {
        json: { action, amountPaise: paise, txnAt: date ? new Date(`${date}T12:00:00+05:30`).toISOString() : null, direction: dir, party: party.trim() || undefined, narration: what.trim() || undefined },
      });
      toast({ text: action === 'confirm' ? 'Thanks — saved in your books' : 'Removed' });
      onDone();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-[15px] font-medium">
            {q.amountPaise != null ? <Amount paise={q.amountPaise} /> : 'An amount'} {q.direction === 'inflow' ? 'received from' : 'paid to'} {q.party || 'someone'}
            {q.txnAt ? <span className="text-text-3"> on {istDate(q.txnAt)}</span> : null}
          </p>
          {q.sent ? <p className="mt-1 text-[13px] text-text-2">You sent: “{q.sent}”</p> : null}
          {q.problems.length ? (
            <ul className="mt-2 list-disc pl-5 text-[13px] text-warn">
              {q.problems.map((p) => <li key={p}>{p}</li>)}
            </ul>
          ) : null}
        </div>
        {q.imageUrl ? (
          <a href={q.imageUrl} target="_blank" rel="noreferrer" className="shrink-0">
            {q.isPdf ? (
              <span className="inline-flex items-center gap-1.5 rounded-md border border-line px-3 py-2 text-[13px] hover:bg-surface-2"><FileText size={16} /> See file</span>
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={q.imageUrl} alt="What you sent" className="h-24 w-24 rounded-md border border-line object-cover" />
            )}
          </a>
        ) : null}
      </div>
      <p className="mt-4 text-[13px] font-medium text-text-2">Is this right? Correct anything that is wrong:</p>
      <div className="mt-2 grid gap-3 sm:grid-cols-2">
        <Field label="Amount (₹)" htmlFor={`a-${q.id}`}><Input id={`a-${q.id}`} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
        <Field label="Date" htmlFor={`d-${q.id}`}><Input id={`d-${q.id}`} type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        <div className="flex flex-col gap-1.5">
          <span className="text-[13px] font-medium text-text-2">Money</span>
          <Segmented label="Money" value={dir} onChange={setDir} options={[{ value: 'outflow', label: 'I paid' }, { value: 'inflow', label: 'I received' }]} />
        </div>
        <Field label={dir === 'inflow' ? 'Received from' : 'Paid to'} htmlFor={`p-${q.id}`}><Input id={`p-${q.id}`} value={party} onChange={(e) => setParty(e.target.value)} /></Field>
        <div className="sm:col-span-2">
          <Field label="What was it for?" htmlFor={`w-${q.id}`}><Input id={`w-${q.id}`} placeholder="e.g. shop rent for December" value={what} onChange={(e) => setWhat(e.target.value)} /></Field>
        </div>
      </div>
      {err ? <p role="alert" className="mt-3 text-sm text-bad">{err}</p> : null}
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <Button variant="ghost" disabled={!!busy} loading={busy === 'ignore'} onClick={() => answer('ignore')}><XCircle size={16} /> Not a real entry</Button>
        <Button variant="primary" disabled={!!busy} loading={busy === 'confirm'} onClick={() => answer('confirm')}><CheckCircle2 size={16} /> Yes, save it</Button>
      </div>
    </Card>
  );
}

/** User login · Questions: entries the system was not sure about, asked in plain words. */
export function OwnerQuestions({ items, kanakku = [] }: { items: Question[]; kanakku?: KanakkuAsk[] }) {
  const router = useRouter();
  const [gone, setGone] = React.useState<Set<string>>(new Set());
  const left = items.filter((q) => !gone.has(q.id));
  const asks = kanakku.filter((q) => !gone.has(q.id));
  const doubts = left.filter((q) => q.bankLine == null), lines = left.filter((q) => q.bankLine != null);
  const done = (id: string) => () => {
    setGone((s) => new Set(s).add(id));
    router.refresh();
  };
  return (
    <>
      <PageHeader title="Questions" meta="We were not sure about these. Please check and answer." />
      {left.length || asks.length ? (
        <div className="flex flex-col gap-4">
          {asks.map((q) => <KanakkuQuestionCard key={q.id} q={q} onDone={done(q.id)} />)}
          {doubts.map((q) => <QuestionCard key={q.id} q={q} onDone={done(q.id)} />)}
          {lines.length ? (
            <div className={doubts.length || asks.length ? 'mt-4' : ''}>
              <h2 className="text-base font-semibold">From your bank statement</h2>
              <p className="mt-1 text-sm text-text-2">We have no bill or screenshot for these. Say what each was for, or send its screenshot.</p>
            </div>
          ) : null}
          {lines.map((q) => <BankLineCard key={q.id} q={q} onDone={done(q.id)} />)}
        </div>
      ) : (
        <EmptyState icon={<CheckCircle2 size={22} />} title="No questions" body="Everything you sent is clear. Nothing to answer now." />
      )}
    </>
  );
}
