'use client';
/**
 * Client → What is missing: every bank line outside Books, under the paper that would explain it, and one message that
 * asks the client for them. Reading only; nothing here posts an entry.
 */
import * as React from 'react';
import Link from 'next/link';
import { Badge, Button, Card, Dialog, EmptyState, Textarea, useToast } from '@ledgerlens/ui';
import { MessageCircle } from 'lucide-react';
import { api } from '../../shared/ui/fetch';
import { useLive } from '../../shared/ui/shell/live';
import { askText, askedIds, dayLabel, monthLabel, rs, type AskPart, type ClientMissing, type MissingLine } from '../shared/missing';

export function ClientMissingView({ clientId, canAsk }: { clientId: string; canAsk: boolean }) {
  const [d, setD] = React.useState<ClientMissing | null>(null);
  const [err, setErr] = React.useState<string | null>(null);
  const load = React.useCallback(async () => {
    try {
      setD(await api<ClientMissing>(`/api/clients/${clientId}/missing`));
      setErr(null);
    } catch (e) {
      setErr((e as Error).message);
    }
  }, [clientId]);
  React.useEffect(() => void load(), [load]);
  useLive((e) => {
    if ((e.type === 'document' || e.type === 'books') && 'clientId' in e && e.clientId === clientId) void load();
  });
  if (err) return <p role="alert" className="text-sm text-bad">{err}</p>;
  if (!d) return <p className="text-sm text-text-3">Loading…</p>;

  const m = d.missing;
  const months = [m.salesMonths.length ? `No sales invoices for ${m.salesMonths.map(monthLabel).join(', ')}` : '', m.purchaseMonths.length ? `No purchase bills for ${m.purchaseMonths.map(monthLabel).join(', ')}` : ''].filter(Boolean);
  const accounts = [
    ...(d.openingGapPaise ? [`Opening balances are incomplete: opening ${d.openingGapPaise > 0 ? 'assets' : 'capital and liabilities'} are ${rs(Math.abs(d.openingGapPaise))} more. The Trial Balance differs by this amount until the rest is entered.`] : []),
    ...d.taxOver.map((t) => `${t.ledger}: ${rs(t.paise)} more was paid than Books shows as owed. A deduction or a bill is missing.`),
  ];
  if (!m.count && !accounts.length && !d.gst.length) return <EmptyState title="Nothing is missing" body="Every bank line is explained and the opening balances agree." />;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <p className="min-w-0 flex-1 basis-72 text-sm text-text-2">
          {m.count ? <><span className="font-semibold text-text">{m.count} bank line{m.count === 1 ? ' is' : 's are'} not in Books</span>: {rs(m.inPaise)} received and {rs(m.outPaise)} paid. Profit, dues and bank balance in Books leave these out.</> : 'Every bank line is explained.'}
        </p>
        {d.companyId && m.count ? <Link className="text-sm underline underline-offset-2" href={`/auditos-books/companies/${d.companyId}/banking`}>Choose accounts in Books</Link> : null}
        {canAsk ? <AskClient clientId={clientId} d={d} /> : null}
      </div>

      {accounts.length ? <Section title="Opening balances and tax" note="Ask the client, then enter them in Books."><Notes items={accounts} /></Section> : null}
      {months.length ? <Section title="Months with no bills" note="The bank statements cover these months."><Notes items={months} /></Section> : null}
      {d.gst.length ? <Section title="GST returns that differ from the Ledger">{d.gst.map((g, i) => <Notes key={i} head={g.fileName} items={g.items} />)}</Section> : null}

      <Section title="Suppliers paid, purchase bills missing" count={m.suppliers.length}>
        <Parties cols={['Paid', 'Bills we have', 'Bills missing']} rows={m.suppliers.map((s) => ({ key: s.party, name: s.party, figures: [s.moneyPaise, s.billPaise, s.shortPaise], lines: s.lines }))} />
      </Section>
      <Section title={d.noSalesInvoices ? 'Money received, reason not known' : 'Money received, sales invoices missing'} count={m.customers.length} note={d.noSalesInvoices ? undefined : 'It may also be an advance, a loan or older dues.'}>
        <Parties cols={['Received', 'Invoices we have', 'Not covered']} rows={m.customers.map((s) => ({ key: s.party, name: s.party, figures: [s.moneyPaise, s.billPaise, s.shortPaise], lines: s.lines }))} />
      </Section>
      <Section title="Bills are here, but which one was paid is not known" count={m.which.length}>
        <Parties cols={['Waiting', 'Bills we have']} rows={m.which.map((s) => ({ key: `${s.dir}${s.party}`, name: s.party, tag: s.dir === 'in' ? 'Received' : 'Paid', figures: [s.lines.reduce((n, l) => n + l.paise, 0), s.billPaise], lines: s.lines }))} />
      </Section>
      <Section title="Expenses with no bill" count={m.expenses.length} note="The bank line says what it was for. Check the bill and TDS before choosing the account.">
        <Parties cols={['Paid']} rows={m.expenses.map((e) => ({ key: `${e.head}${e.party}`, name: e.party, tag: e.head, figures: [e.paise], lines: e.lines }))} />
      </Section>
      <Section title="Tax payments not explained" count={m.tax.length}><Lines lines={m.tax} /></Section>
      <Section title="Cash deposited or withdrawn" count={m.cash.length}><Lines lines={m.cash} /></Section>
      <Section title="No name on the bank line" count={m.unnamed.length}><Lines lines={m.unnamed} /></Section>
      <Section title="Returned cheques" count={m.returned.length} note="The deposit and its return cancel each other. Nothing to ask the client."><Lines lines={m.returned} /></Section>
    </div>
  );
}

function Section({ title, count, note, children }: { title: string; count?: number; note?: string; children: React.ReactNode }) {
  if (count === 0) return null;
  return (
    <Card className="overflow-hidden">
      <div className="border-b border-line bg-surface-2 px-4 py-2.5">
        <h2 className="text-sm font-semibold">{title}{count ? ` · ${count}` : ''}</h2>
        {note ? <p className="text-[12px] text-text-3">{note}</p> : null}
      </div>
      {children}
    </Card>
  );
}

function Notes({ items, head }: { items: string[]; head?: string }) {
  return (
    <div className="border-b border-line px-4 py-3 text-sm last:border-0">
      {head ? <p className="mb-1 break-words font-medium">{head}</p> : null}
      <ul className="flex list-disc flex-col gap-1 pl-5 text-text-2">{items.map((x, i) => <li key={i}>{x}</li>)}</ul>
    </div>
  );
}

function Lines({ lines }: { lines: MissingLine[] }) {
  return (
    <ul className="divide-y divide-line text-[13px]">
      {lines.map((l) => (
        <li key={l.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-4 py-2">
          <span className="num w-14 text-text-3">{dayLabel(l.day)}</span>
          <span className="num w-28 font-medium">{rs(l.paise)}</span>
          <span className="w-16 text-text-3">{l.dir === 'in' ? 'received' : 'paid'}</span>
          <span className="min-w-0 flex-1 basis-60 break-words text-text-2">{l.narration || 'No description'}</span>
          <Link className="underline underline-offset-2" href={`/t/${l.id}`} prefetch={false}>Open</Link>
        </li>
      ))}
    </ul>
  );
}

function Parties({ cols, rows }: { cols: string[]; rows: { key: string; name: string; tag?: string; figures: number[]; lines: MissingLine[] }[] }) {
  return (
    <div>
      {rows.map((r) => (
        <details key={r.key} className="border-b border-line last:border-0">
          <summary className="flex cursor-pointer flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-sm hover:bg-surface-2">
            <span className="min-w-0 flex-1 basis-48 font-medium">{r.name}{r.tag ? <Badge className="ml-2">{r.tag}</Badge> : null} <span className="text-[12px] font-normal text-text-3">{r.lines.length} line{r.lines.length === 1 ? '' : 's'}</span></span>
            {r.figures.map((f, i) => (
              <span key={i} className="flex w-28 flex-col text-right"><span className="text-[12px] text-text-3">{cols[i]}</span><span className="num">{f ? rs(f) : 'None'}</span></span>
            ))}
          </summary>
          <div className="border-t border-line"><Lines lines={r.lines} /></div>
        </details>
      ))}
    </div>
  );
}

const PART_LABEL: Record<AskPart, string> = { suppliers: 'Purchase bills', customers: 'Receipts', which: 'Which bill was paid', expenses: 'Expense bills', tax: 'Tax payments', cash: 'Cash deposits', unnamed: 'No name', months: 'Months with no bills', opening: 'Opening balances' };

/** The message is shown first and can be changed: nothing goes to the client until a person clicks Send. */
function AskClient({ clientId, d }: { clientId: string; d: ClientMissing }) {
  const toast = useToast();
  const m = d.missing;
  const has: Record<AskPart, boolean> = { suppliers: !!m.suppliers.length, customers: !!m.customers.length, which: !!m.which.length, expenses: !!m.expenses.length, tax: !!m.tax.length, cash: !!m.cash.length, unnamed: !!m.unnamed.length, months: !!(m.salesMonths.length || m.purchaseMonths.length), opening: !!d.openingGapPaise };
  const all = (Object.keys(PART_LABEL) as AskPart[]).filter((p) => has[p]);
  const [open, setOpen] = React.useState(false);
  const [parts, setParts] = React.useState<ReadonlySet<AskPart>>(new Set());
  const [text, setText] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const choose = (p: ReadonlySet<AskPart>) => { setParts(p); setText(askText(m, p, d.noSalesInvoices)); };
  async function send() {
    setBusy(true);
    try {
      await api(`/api/clients/${clientId}/missing`, { json: { text, txIds: askedIds(m, parts) } });
      toast({ text: "Sent to the client's WhatsApp group" });
      setOpen(false);
    } catch (e) {
      toast({ text: (e as Error).message, tone: 'bad' });
    } finally {
      setBusy(false);
    }
  }
  if (!all.length) return null;
  return (
    <>
      <Button variant="accent" className="min-h-11" onClick={() => { choose(new Set(all)); setOpen(true); }}><MessageCircle size={15} /> Send to client</Button>
      <Dialog open={open} onOpenChange={setOpen} title="Ask the client on WhatsApp">
        <div className="flex flex-col gap-3">
          <fieldset className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
            <legend className="mb-1 text-[12px] font-medium text-text-2">Ask for</legend>
            {all.map((p) => (
              <label key={p} className="flex items-center gap-2">
                <input type="checkbox" checked={parts.has(p)} onChange={(e) => { const n = new Set(parts); if (e.target.checked) n.add(p); else n.delete(p); choose(n); }} /> {PART_LABEL[p]}
              </label>
            ))}
          </fieldset>
          <Textarea aria-label="Message to the client" className="min-h-64 text-[13px]" value={text} maxLength={12000} onChange={(e) => setText(e.target.value)} />
          <p className="text-[12px] text-text-3">Goes to the client&apos;s WhatsApp group as one message. Changing what to ask for writes the message again.</p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" className="min-h-11" onClick={() => setOpen(false)}>Cancel</Button>
            <Button variant="accent" className="min-h-11" disabled={!text.trim()} loading={busy} onClick={send}>Send</Button>
          </div>
        </div>
      </Dialog>
    </>
  );
}
