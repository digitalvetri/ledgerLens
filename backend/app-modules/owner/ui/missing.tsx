'use client';
import * as React from 'react';
import { CheckCircle2, MessageSquareText, Upload } from 'lucide-react';
import { Amount, Banner, Button, ButtonLink, Card, EmptyState, Field, Input, PageHeader, Select, Skeleton, useToast } from '@ledgerlens/ui';
import { dayLabel, missingBetween, monthLabel, rs, type MissingLine, type OwnerMissing } from '../../clients/shared/missing';
import { api } from '../../shared/ui/fetch';
import { useFresh } from './fresh';

const lastDay = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
const plain = (t: string) => t.replace(/\bITC\b/g, 'GST credit on purchases,').replace(/\bthe Ledger\b/g, 'your books').replace(/\b(Ledger|Books)\b/g, 'your books').replace(/3\.1\(d\) of the return shows reverse-charge tax/i, 'The return shows GST you must pay yourself (on rent, transport and the like),').replace(/reverse-charge bill/gi, 'bill for it');

type Ask = { key: string; title: string; tag?: string; lines: MissingLine[]; /** the caption a file sent from here carries */ caption: string; file: string; party: string; what: string; hint: string };

/** Sends files with the caption that says what they are; they are read like anything sent on the Send page. */
function UploadButton({ caption, label, name }: { caption: string; label: string; name: string }) {
  const toast = useToast();
  const input = React.useRef<HTMLInputElement>(null);
  const [busy, setBusy] = React.useState(false);
  const send = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusy(true);
    try {
      const form = new FormData();
      for (const f of Array.from(files)) { form.append('files', f); form.append('captions', caption); }
      const res = await fetch('/api/my/upload', { method: 'POST', body: form });
      if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? 'The file could not be sent. Try again.');
      toast({ text: 'Sent. This clears once the file is read and fits the payment.' });
    } catch (e) {
      toast({ text: (e as Error).message, tone: 'bad' });
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  };
  return (
    <>
      <input ref={input} type="file" multiple hidden aria-label={`${label}: ${name}`} accept="image/*,.pdf,.xlsx,.xls,.csv,.zip" onChange={(e) => void send(e.target.files)} />
      <Button variant="secondary" loading={busy} disabled={busy} aria-label={`${label}: ${name}`} onClick={() => input.current?.click()}><Upload size={16} /> {label}</Button>
    </>
  );
}

/** One name with its payments: send the paper, or say what it was. One answer can be for every payment listed. */
function AskRow({ a, onDone }: { a: Ask; onDone: (ids: string[]) => void }) {
  const toast = useToast();
  const id = React.useId();
  const [open, setOpen] = React.useState(false);
  const [party, setParty] = React.useState(a.party);
  const [what, setWhat] = React.useState(a.what);
  const [picked, setPicked] = React.useState<ReadonlySet<string>>(() => new Set(a.lines.map((l) => l.id)));
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  const chosen = a.lines.filter((l) => picked.has(l.id));
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!what.trim()) return setErr('Say what it was for');
    if (!chosen.length) return setErr('Choose at least one payment');
    setBusy(true);
    setErr(null);
    const saved: string[] = [];
    try {
      for (const l of chosen) {
        await api(`/api/my/questions/${l.id}`, { json: { action: 'confirm', party: party.trim() || undefined, narration: what.trim() } });
        saved.push(l.id);
      }
      toast({ text: saved.length === 1 ? 'Thanks. Saved in your books' : `Thanks. Saved for ${saved.length} payments` });
      setOpen(false);
    } catch (x) {
      setErr(`${saved.length ? `${saved.length} saved. ` : ''}${(x as Error).message}`);
    } finally {
      setBusy(false);
      if (saved.length) onDone(saved);
    }
  };
  return (
    <div className="border-b border-line px-4 py-4 last:border-0 sm:px-5">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1 basis-64">
          <p className="break-words text-[15px] font-medium">{a.title}{a.tag ? <span className="font-normal text-text-3"> · {a.tag}</span> : null}</p>
          <p className="mt-0.5 text-[13px] text-text-2">
            {a.lines.map((l, i) => <React.Fragment key={l.id}>{i ? ', ' : ''}<Amount paise={l.paise} /> {l.dir === 'in' ? 'received' : 'paid'} on {dayLabel(l.day)}</React.Fragment>)}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <UploadButton caption={a.caption} label={a.file} name={a.title} />
          <Button variant="secondary" aria-expanded={open} aria-label={`Give reason: ${a.title}`} onClick={() => setOpen((v) => !v)}><MessageSquareText size={16} /> Give reason</Button>
        </div>
      </div>
      {open ? (
        <form onSubmit={save} className="mt-4">
          {a.lines.length > 1 ? (
            <fieldset className="mb-3 flex flex-col gap-1 text-sm">
              <legend className="mb-1 text-[13px] font-medium text-text-2">This answer is for</legend>
              {a.lines.map((l) => (
                <label key={l.id} className="flex min-h-8 items-center gap-2">
                  <input type="checkbox" className="size-4" checked={picked.has(l.id)} onChange={(e) => setPicked((s) => { const n = new Set(s); if (e.target.checked) n.add(l.id); else n.delete(l.id); return n; })} />
                  <Amount paise={l.paise} /> on {dayLabel(l.day)}
                </label>
              ))}
            </fieldset>
          ) : null}
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="What was it for?" htmlFor={`${id}w`}><Input id={`${id}w`} placeholder={a.hint} value={what} onChange={(e) => setWhat(e.target.value)} /></Field>
            <Field label={a.lines[0]?.dir === 'in' ? 'Received from' : 'Paid to'} htmlFor={`${id}p`}><Input id={`${id}p`} value={party} onChange={(e) => setParty(e.target.value)} /></Field>
          </div>
          <p className="mt-2 break-words text-[12px] text-text-3">The bank wrote: {chosen[0]?.narration || a.lines[0]?.narration || 'nothing'}</p>
          {err ? <p role="alert" className="mt-2 text-sm text-bad">{err}</p> : null}
          <div className="mt-3 flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" variant="primary" loading={busy} disabled={busy}><CheckCircle2 size={16} /> Save</Button>
          </div>
        </form>
      ) : null}
    </div>
  );
}

function Section({ title, note, count, children }: { title: string; note?: string; count: number; children: React.ReactNode }) {
  if (!count) return null;
  return (
    <section>
      <h2 className="text-base font-semibold">{title} <span className="num font-normal text-text-3">({count})</span></h2>
      {note ? <p className="mt-0.5 text-sm text-text-2">{note}</p> : null}
      <Card className="mt-2 overflow-hidden">{children}</Card>
    </section>
  );
}

function Item({ text, children }: { text: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-4 last:border-0 sm:px-5">
      <div className="min-w-0 flex-1 basis-64 break-words text-sm">{text}</div>
      {children}
    </div>
  );
}

/** User login · What is missing: read when the page opens, and again whenever something it lists may have changed. */
export function OwnerMissingView() {
  const [d, setD] = React.useState<OwnerMissing | null>(null);
  const [err, setErr] = React.useState<string | null>(null);
  const load = React.useCallback(() => { api<OwnerMissing>('/api/my/missing').then((r) => { setD(r); setErr(null); }, (e: Error) => setErr(e.message)); }, []);
  React.useEffect(load, [load]);
  useFresh(load);
  return (
    <>
      <PageHeader title="What is missing" meta="Send or answer these to complete your accounts. Each one clears by itself once it is settled." />
      {err ? <Banner tone="bad" className="mb-5">{err}</Banner> : null}
      {d ? <MissingList d={d} reload={load} /> : err ? null : <div className="flex flex-col gap-3">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-20" />)}</div>}
    </>
  );
}

/** Everything the accounts still need, for the days chosen, each with the way to give it. */
function MissingList({ d, reload }: { d: OwnerMissing; reload: () => void }) {
  const [gone, setGone] = React.useState<ReadonlySet<string>>(new Set());
  const [pick, setPick] = React.useState('all');
  const [from, setFrom] = React.useState('');
  const [to, setTo] = React.useState('');
  const months = React.useMemo(() => {
    const m = d.missing;
    const days = [...[...m.suppliers, ...m.customers, ...m.which, ...m.expenses].flatMap((g) => g.lines), ...m.tax, ...m.cash, ...m.unnamed].map((l) => l.day.slice(0, 7));
    return [...new Set([...days, ...m.salesMonths, ...m.purchaseMonths])].sort();
  }, [d]);
  const [a, b] = pick === 'all' ? ['', ''] : pick === 'days' ? [from, to] : [`${pick}-01`, lastDay(pick)];
  const wrong = !!a && !!b && a > b;
  const m = missingBetween(d.missing, a, b);
  const left = <T extends { lines: MissingLine[] }>(g: T[]) => g.map((x) => ({ ...x, lines: x.lines.filter((l) => !gone.has(l.id)) })).filter((x) => x.lines.length);
  const single = (ls: MissingLine[], x: Omit<Ask, 'key' | 'lines' | 'party' | 'title'> & { title: (l: MissingLine) => string }): Ask[] => ls.filter((l) => !gone.has(l.id)).map((l) => ({ ...x, key: l.id, title: x.title(l), lines: [l], party: '' }));
  const have = (g: { billPaise: number }) => (g.billPaise ? `we have bills of ${rs(g.billPaise)}` : 'no bill yet');

  const suppliers: Ask[] = left(m.suppliers).map((s) => ({ key: `s${s.party}`, title: s.party, tag: have(s), lines: s.lines, caption: `Purchase bill from ${s.party}`, file: 'Upload bill', party: s.party, what: '', hint: 'e.g. goods purchase, advance' }));
  const customers: Ask[] = left(m.customers).map((s) => ({ key: `c${s.party}`, title: s.party, tag: d.noSalesInvoices ? undefined : have(s), lines: s.lines, caption: d.noSalesInvoices ? `Received from ${s.party}` : `Sales bill to ${s.party}`, file: d.noSalesInvoices ? 'Upload proof' : 'Upload bill', party: s.party, what: '', hint: 'e.g. sales, advance, loan' }));
  const which: Ask[] = left(m.which).map((s) => ({ key: `w${s.dir}${s.party}`, title: s.party, tag: have(s), lines: s.lines, caption: s.dir === 'in' ? `Sales bill to ${s.party}` : `Purchase bill from ${s.party}`, file: 'Upload bill', party: s.party, what: '', hint: 'e.g. against bill 1108' }));
  const expenses: Ask[] = left(m.expenses).map((e) => ({ key: `e${e.head}${e.party}`, title: e.party, tag: e.head, lines: e.lines, caption: `${e.head} bill from ${e.party}`, file: 'Upload bill', party: e.party, what: e.head, hint: 'e.g. transport, rent' }));
  const tax = single(m.tax, { title: () => 'Tax payment', caption: 'Tax challan', file: 'Upload challan', what: '', hint: 'e.g. TDS for September' });
  const cash = single(m.cash, { title: (l) => (l.dir === 'in' ? 'Cash put into the bank' : 'Cash taken from the bank'), caption: 'Cash deposit slip', file: 'Upload slip', what: '', hint: 'e.g. shop sales cash, my own money, loan' });
  const unnamed = single(m.unnamed, { title: (l) => (l.dir === 'in' ? 'Money received, no name' : 'Money paid, no name'), caption: 'Bill', file: 'Upload bill', what: '', hint: 'e.g. rent, purchase, salary' });
  const bills = [...m.purchaseMonths.map((k) => ({ k, kind: 'purchase' as const })), ...m.salesMonths.map((k) => ({ k, kind: 'sales' as const }))];
  const gst = d.gst.flatMap((g) => g.items.map((t) => ({ file: g.fileName, t: plain(t) })));
  const opening = d.openingGapPaise ? 1 : 0;
  const total = [suppliers, customers, which, expenses, tax, cash, unnamed, bills, gst, d.taxOver, d.files].reduce((n, x) => n + x.length, 0) + opening + (d.doubts ? 1 : 0);
  const done = (ids: string[]) => { setGone((s) => new Set([...s, ...ids])); reload(); };
  const rows = (list: Ask[]) => list.map((x) => <AskRow key={`${x.key}|${x.lines.map((l) => l.id).join()}`} a={x} onDone={done} />);

  return (
    <>
      <div className="mb-6 flex flex-wrap items-end gap-3">
        <Field label="Show" htmlFor="miss-pick">
          <Select id="miss-pick" value={pick} onChange={(e) => setPick(e.target.value)}>
            <option value="all">All days</option>
            {months.map((k) => <option key={k} value={k}>{monthLabel(k)}</option>)}
            <option value="days">Choose days</option>
          </Select>
        </Field>
        {pick === 'days' ? (
          <>
            <Field label="From" htmlFor="miss-from"><Input id="miss-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
            <Field label="To" htmlFor="miss-to"><Input id="miss-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
          </>
        ) : null}
        <p className="pb-2.5 text-sm font-medium" aria-live="polite">{total ? `${total} left` : 'Nothing left'}</p>
      </div>
      {wrong ? <Banner tone="warn" className="mb-5">The From date is after the To date.</Banner> : null}
      {!total ? <EmptyState icon={<CheckCircle2 size={22} />} title="Nothing is missing" body={pick === 'all' ? 'Your accounts have everything they need so far.' : 'Nothing is missing for these days.'} /> : null}
      <div className="flex flex-col gap-7">
        <Section title="Purchase bills" note="You paid these suppliers, and their bills do not cover it." count={suppliers.length}>{rows(suppliers)}</Section>
        <Section title={d.noSalesInvoices ? 'Money received' : 'Sales bills'} note="You received this money. Send the bill, or say what it was." count={customers.length}>{rows(customers)}</Section>
        <Section title="Which bill was it for?" note="The bills are here. Say which one each payment was for." count={which.length}>{rows(which)}</Section>
        <Section title="Expense bills" note="The bank says what these were for. Send the bill, or save the reason." count={expenses.length}>{rows(expenses)}</Section>
        <Section title="Tax payments" count={tax.length}>{rows(tax)}</Section>
        <Section title="Cash in and out of the bank" note="Say where the cash came from, or what it was used for." count={cash.length}>{rows(cash)}</Section>
        <Section title="Other payments" count={unnamed.length}>{rows(unnamed)}</Section>
        <Section title="Months with no bills" note="Your bank statement covers these months." count={bills.length}>
          {bills.map((x) => <Item key={x.kind + x.k} text={`No ${x.kind} bills for ${monthLabel(x.k)}`}><UploadButton caption={x.kind === 'sales' ? 'Sales bills' : 'Purchase bills'} label="Upload bills" name={`${x.kind} ${monthLabel(x.k)}`} /></Item>)}
        </Section>
        <Section title="GST" note={pick === 'all' ? 'Your GST papers and your books do not agree.' : 'Your GST papers and your books do not agree. Shown for every date.'} count={gst.length + d.taxOver.length}>
          {gst.map((g, i) => <Item key={i} text={<>{g.t}<span className="mt-0.5 block text-[12px] text-text-3">{g.file}</span></>}><UploadButton caption="Purchase bill" label="Upload bills" name={`GST ${i + 1}`} /></Item>)}
          {d.taxOver.map((t) => <Item key={t.ledger} text={`${t.ledger}: ${rs(t.paise)} more was paid than your books show as owed.`}><UploadButton caption="Tax challan" label="Upload challan" name={t.ledger} /></Item>)}
        </Section>
        <Section title="Opening balances" note="What the business had and owed on the day these accounts begin. Every date needs it." count={opening}>
          <Item text={`Your accounts start with ${rs(Math.abs(d.openingGapPaise))} that is not explained yet. Send last year's Balance Sheet or Trial Balance.`}><UploadButton caption="Opening balance sheet" label="Upload Balance Sheet" name="Opening balances" /></Item>
        </Section>
        <Section title="Statements and files" count={d.files.length}>
          {d.files.map((f) => <Item key={f.id} text={<><span className="font-medium">{f.title}</span><span className="block text-text-2">{f.body}</span></>}><ButtonLink href={f.href}>Open Send</ButtonLink></Item>)}
        </Section>
        <Section title="Questions about what you sent" count={d.doubts}>
          <Item text={d.doubts === 1 ? '1 entry needs your answer' : `${d.doubts} entries need your answer`}><ButtonLink href="/my/questions">Answer now</ButtonLink></Item>
        </Section>
      </div>
    </>
  );
}
