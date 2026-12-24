'use client';
import * as React from 'react';
import { Pencil, Plus, ReceiptText, Trash2, X } from 'lucide-react';
import { Amount, Banner, Button, Card, EmptyState, Field, Input, PageHeader, Select, Sheet, Skeleton, useToast } from '@ledgerlens/ui';
import { istDate } from '../../shared/ui/format';
import { api } from '../../shared/ui/fetch';
import { ConfirmDelete } from './confirm-delete';
import { useFresh } from './fresh';

// The shapes /api/my/vouchers answers with (data-entry/server/ownerVouchers.ts).
type Row = { id: string; date: string; number: string; type: string; typeName: string; party: string | null; narration: string | null; amountPaise: number };
type Side = 'dr' | 'cr';
type Voucher = Row & { version: number; reference: string | null; hasItems: boolean; lines: { id: string; ledgerId: string; ledger: string; side: Side; amountPaise: number }[]; ledgers: { id: string; name: string; fixed: boolean }[] };
/** `name`: typed over the chosen account; undefined while it is only chosen from the list. */
type Line = { key: string; id?: string; ledgerId: string; name?: string; side: Side; amount: string };

const TYPES: [string, string][] = [['payment', 'Payment'], ['receipt', 'Receipt'], ['purchase', 'Purchase'], ['sales', 'Sales'], ['contra', 'Contra (own accounts)'], ['journal', 'Journal'], ['debit_note', 'Debit note'], ['credit_note', 'Credit note'], ['payroll', 'Payroll']];
/** What the two sides mean, in plain words. */
const SIDES: Record<string, Record<Side, string>> = {
  payment: { dr: 'Paid for / to', cr: 'Paid from' },
  receipt: { dr: 'Received in', cr: 'Received for / from' },
  contra: { dr: 'Moved to', cr: 'Moved from' },
};
const sideLabel = (type: string, side: Side) => SIDES[type]?.[side] ?? (side === 'dr' ? 'Debit account' : 'Credit account');
/** Exact paise from what was typed ("1,250.50"), or null when it is not an amount. */
const toPaise = (s: string): number | null => {
  const m = /^(\d{1,12})(?:\.(\d{1,2}))?$/.exec(s.replace(/[,\s₹]/g, ''));
  const p = m ? Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0')) : 0;
  return p > 0 ? p : null;
};
const fromPaise = (p: number) => (p % 100 ? (p / 100).toFixed(2) : String(p / 100));
const day = (d: string) => istDate(`${d}T00:00:00+05:30`);

/** An account: chosen from the list, or its name typed with the pencil (not for bank, cash and tax accounts). */
function LedgerField({ id, label, line, ledgers, disabled, onChange }: { id: string; label: string; line: Line; ledgers: Voucher['ledgers']; disabled?: boolean; onChange: (p: Partial<Line>) => void }) {
  const chosen = ledgers.find((l) => l.id === line.ledgerId);
  if (line.name !== undefined) {
    return (
      <div>
        <div className="flex items-center gap-2">
          <Input id={id} aria-label={label} autoFocus maxLength={100} value={line.name} onFocus={(e) => e.target.select()} onChange={(e) => onChange({ name: e.target.value })} />
          <Button type="button" variant="ghost" size="sm" aria-label={`Choose ${label} from the list`} title="Back to the list" onClick={() => onChange({ name: undefined })}><X size={15} /></Button>
        </div>
        <p className="mt-1 text-[12px] text-text-3">Changes this voucher only.</p>
      </div>
    );
  }
  const list = (
    <Select id={id} aria-label={label} value={line.ledgerId} disabled={disabled} onChange={(e) => onChange({ ledgerId: e.target.value })}>
      <option value="">Choose an account</option>
      {ledgers.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
    </Select>
  );
  if (disabled || !chosen || chosen.fixed) return list;
  return (
    <div className="flex items-center gap-2">
      <div className="min-w-0 flex-1">{list}</div>
      <Button type="button" variant="ghost" size="sm" aria-label={`Edit ${label}`} title="Edit" onClick={() => onChange({ name: chosen.name })}><Pencil size={15} /></Button>
    </div>
  );
}

function EditVoucher({ v, onSaved, onClose }: { v: Voucher; onSaved: () => void; onClose: () => void }) {
  const toast = useToast();
  const [date, setDate] = React.useState(v.date);
  const [reference, setReference] = React.useState(v.reference ?? '');
  const [narration, setNarration] = React.useState(v.narration ?? '');
  const [lines, setLines] = React.useState<Line[]>(() => v.lines.map((l) => ({ key: l.id, id: l.id, ledgerId: l.ledgerId, side: l.side, amount: fromPaise(l.amountPaise) })));
  const [simple, setSimple] = React.useState(v.lines.length === 2 && v.lines[0]!.side !== v.lines[1]!.side);
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  // An account switched off since stays readable on the line it is on.
  const ledgers = React.useMemo(() => {
    const known = new Set(v.ledgers.map((l) => l.id));
    return [...v.ledgers, ...v.lines.filter((l) => !known.has(l.ledgerId)).map((l) => ({ id: l.ledgerId, name: l.ledger, fixed: true }))];
  }, [v]);
  const set = (key: string, p: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...p } : l)));
  const total = (s: Side) => lines.filter((l) => l.side === s).reduce((n, l) => n + (toPaise(l.amount) ?? 0), 0);
  const [dr, cr] = [total('dr'), total('cr')];
  const locked = v.hasItems;

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    if (!date) return setErr('Enter the date');
    if (lines.some((l) => !l.ledgerId)) return setErr('Choose an account on every line');
    if (lines.some((l) => l.name !== undefined && !l.name.trim())) return setErr('Type a name for the account');
    if (lines.some((l) => toPaise(l.amount) == null)) return setErr('Enter a correct amount on every line');
    if (dr !== cr) return setErr('Debit and credit must be equal');
    setBusy(true);
    try {
      await api(`/api/my/vouchers/${v.id}`, {
        method: 'PATCH',
        json: { version: v.version, date, reference: reference.trim() || null, narration: narration.trim() || null, lines: lines.map((l) => ({ id: l.id, ledgerId: l.ledgerId, name: l.name?.trim(), side: l.side, amountPaise: toPaise(l.amount) })) },
      });
      toast({ text: `${v.number} saved` });
      onSaved();
    } catch (x) {
      setErr((x as Error).message);
      setBusy(false);
    }
  };

  return (
    <form onSubmit={save} className="flex flex-col gap-4 p-5">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Date" htmlFor="v-date"><Input id="v-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        <Field label="Bill / reference no." htmlFor="v-ref"><Input id="v-ref" value={reference} maxLength={100} onChange={(e) => setReference(e.target.value)} /></Field>
      </div>
      {locked ? <p className="rounded-[var(--radius-sm)] bg-surface-2 px-3 py-2 text-[13px] text-text-2">This voucher has stock items, so only its date, bill number and note can be changed here.</p> : null}
      {simple ? (
        <>
          <Field label="Amount (₹)" htmlFor="v-amt">
            <Input id="v-amt" inputMode="decimal" disabled={locked} value={lines[0]!.amount} onChange={(e) => setLines((ls) => ls.map((l) => ({ ...l, amount: e.target.value })))} />
          </Field>
          {[...lines].sort((a, b) => (a.side === b.side ? 0 : a.side === 'dr' ? -1 : 1)).map((l) => (
            <Field key={l.key} label={sideLabel(v.type, l.side)} htmlFor={`v-${l.key}`}>
              <LedgerField id={`v-${l.key}`} label={sideLabel(v.type, l.side)} line={l} ledgers={ledgers} disabled={locked} onChange={(p) => set(l.key, p)} />
            </Field>
          ))}
          {locked ? null : <Button type="button" variant="ghost" size="sm" className="self-start" onClick={() => setSimple(false)}><Plus size={16} /> Split into more accounts</Button>}
        </>
      ) : (
        <div className="flex flex-col gap-3">
          {lines.map((l, i) => (
            <div key={l.key} className="grid grid-cols-[1fr_auto] gap-2 rounded-[var(--radius-sm)] border border-line p-3 sm:grid-cols-[1fr_110px_120px_auto] sm:border-0 sm:p-0">
              <div className="col-span-2 sm:col-span-1"><LedgerField id={`v-${l.key}`} label={`Account on line ${i + 1}`} line={l} ledgers={ledgers} disabled={locked} onChange={(p) => set(l.key, p)} /></div>
              <Select aria-label={`Debit or credit on line ${i + 1}`} value={l.side} disabled={locked} onChange={(e) => set(l.key, { side: e.target.value as Side })}><option value="dr">Debit</option><option value="cr">Credit</option></Select>
              <Input aria-label={`Amount on line ${i + 1}`} inputMode="decimal" className="num text-right" value={l.amount} disabled={locked} onChange={(e) => set(l.key, { amount: e.target.value })} />
              {locked ? null : <Button type="button" variant="ghost" aria-label={`Remove line ${i + 1}`} disabled={lines.length <= 2} onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}><Trash2 size={16} /></Button>}
            </div>
          ))}
          {locked ? null : <Button type="button" variant="ghost" size="sm" className="self-start" onClick={() => setLines((ls) => [...ls, { key: `new-${Date.now()}-${ls.length}`, ledgerId: '', side: dr < cr ? 'dr' : 'cr', amount: dr === cr ? '' : fromPaise(Math.abs(dr - cr)) }])}><Plus size={16} /> Add a line</Button>}
          <p className={`text-[13px] ${dr === cr ? 'text-text-2' : 'text-bad'}`}>Debit <Amount paise={dr} /> · Credit <Amount paise={cr} />{dr === cr ? '' : ' — must be equal'}</p>
        </div>
      )}
      <Field label="Note" htmlFor="v-note"><Input id="v-note" value={narration} maxLength={1000} onChange={(e) => setNarration(e.target.value)} /></Field>
      {err ? <p role="alert" className="text-sm text-bad">{err}</p> : null}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
        <Button type="submit" variant="primary" loading={busy} disabled={busy}>Save changes</Button>
      </div>
    </form>
  );
}

/** User login · Vouchers: every voucher in their Books, newest first; one can be opened and corrected. */
export function OwnerVouchers() {
  const [q, setQ] = React.useState('');
  const [type, setType] = React.useState('');
  const [data, setData] = React.useState<{ items: Row[]; total: number } | null>(null);
  const [err, setErr] = React.useState<string | null>(null);
  const [more, setMore] = React.useState(false);
  const [openId, setOpenId] = React.useState<Row | null>(null);
  const [voucher, setVoucher] = React.useState<Voucher | null>(null);
  const [openErr, setOpenErr] = React.useState<string | null>(null);
  const [gone, setGone] = React.useState<Row | null>(null);
  const seq = React.useRef(0);

  // `keep`: read again as many as are on screen, so "Show more" is not undone by an update.
  const load = React.useCallback(async (offset: number, keep = 0) => {
    const mine = ++seq.current;
    try {
      const r = await api<{ items: Row[]; total: number }>(`/api/my/vouchers?${new URLSearchParams({ q: q.trim(), type, offset: String(offset), ...(keep > 50 ? { limit: String(keep) } : {}) })}`);
      if (mine !== seq.current) return; // a newer search has answered already
      setErr(null);
      setData((d) => (offset && d ? { total: r.total, items: [...d.items, ...r.items.filter((x) => !d.items.some((y) => y.id === x.id))] } : r));
    } catch (e) {
      if (mine === seq.current) setErr((e as Error).message);
    }
  }, [q, type]);
  React.useEffect(() => {
    const t = setTimeout(() => void load(0), q ? 300 : 0);
    return () => clearTimeout(t);
  }, [load, q]);

  useFresh(() => void load(0, data?.items.length ?? 0));

  const wanted = React.useRef('');
  const open = async (r: Row) => {
    wanted.current = r.id;
    setOpenId(r);
    setVoucher(null);
    setOpenErr(null);
    try {
      const v = await api<Voucher>(`/api/my/vouchers/${r.id}`);
      if (wanted.current === r.id) setVoucher(v);
    } catch (e) {
      if (wanted.current === r.id) setOpenErr((e as Error).message);
    }
  };
  const close = () => { wanted.current = ''; setOpenId(null); };
  const filtered = !!q.trim() || !!type;

  return (
    <>
      <PageHeader title="Vouchers" meta="Every entry in your books. Edit or delete one; your reports follow." />
      <div className="mb-4 flex flex-wrap gap-3">
        <Input aria-label="Search vouchers" type="search" placeholder="Search name, note or number" className="w-full sm:w-80" value={q} onChange={(e) => setQ(e.target.value)} />
        <Select aria-label="Voucher type" className="w-full sm:w-52" value={type} onChange={(e) => setType(e.target.value)}>
          <option value="">All types</option>
          {TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </Select>
      </div>
      {err ? <Banner tone="bad">{err}</Banner> : null}
      {!data ? (err ? null : <Skeleton className="h-64 w-full" />) : !data.items.length ? (
        <EmptyState icon={<ReceiptText size={22} />} title={filtered ? 'Nothing found' : 'No vouchers yet'} body={filtered ? 'Try another word or type.' : 'They are made from what you send. A bank line gets its voucher when you answer its question.'} />
      ) : (
        <Card className="overflow-hidden p-0">
          <div className="overflow-x-auto">
            <table className="w-full text-sm sm:min-w-[720px]">
              <thead className="text-left text-[12px] text-text-3">
                <tr>
                  <th className="px-4 py-2.5 font-normal">Date</th>
                  <th className="hidden px-3 py-2.5 font-normal sm:table-cell">Number</th>
                  <th className="hidden px-3 py-2.5 font-normal sm:table-cell">Type</th>
                  <th className="px-3 py-2.5 font-normal">Details</th>
                  <th className="px-3 py-2.5 text-right font-normal">Amount</th>
                  <th className="px-4 py-2.5"><span className="sr-only">Edit or delete</span></th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((r) => (
                  <tr key={r.id} className="border-t border-line hover:bg-surface-2">
                    <td className="whitespace-nowrap px-4 py-2.5">{day(r.date)}</td>
                    <td className="num hidden whitespace-nowrap px-3 py-2.5 text-text-2 sm:table-cell">{r.number}</td>
                    <td className="hidden whitespace-nowrap px-3 py-2.5 sm:table-cell">{r.typeName}</td>
                    <td className="max-w-[420px] px-3 py-2.5"><span className="line-clamp-2 break-words" title={r.narration ?? undefined}>{[r.party, r.narration].filter(Boolean).join(' · ') || '—'}</span></td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right"><Amount paise={r.amountPaise} /></td>
                    <td className="whitespace-nowrap px-4 py-1.5 text-right"><Button variant="ghost" size="sm" aria-label={`Edit ${r.number}`} onClick={() => void open(r)}><Pencil size={15} /> <span className="hidden sm:inline">Edit</span></Button><Button variant="ghost" size="sm" aria-label={`Delete ${r.number}`} title="Delete" onClick={() => setGone(r)}><Trash2 size={15} /></Button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {data.items.length < data.total ? (
            <div className="flex items-center justify-between gap-3 border-t border-line px-4 py-3 text-[13px] text-text-3">
              <span>{data.items.length} of {data.total}</span>
              <Button size="sm" loading={more} onClick={async () => { setMore(true); await load(data.items.length); setMore(false); }}>Show more</Button>
            </div>
          ) : null}
        </Card>
      )}
      <ConfirmDelete
        target={gone ? { url: `/api/my/vouchers/${gone.id}`, title: `Delete ${gone.typeName} ${gone.number}?`, what: [gone.party, gone.narration].filter(Boolean).join(' · ') || gone.number, note: 'It is deleted for good: your books and reports no longer count it. The photo you sent stays in Send. If the money is on your bank statement, that line will be asked again in Questions.' } : null}
        onClose={() => setGone(null)} onDeleted={() => void load(0)} />
      <Sheet open={!!openId} onOpenChange={(o) => { if (!o) close(); }} title={openId ? `${openId.typeName} ${openId.number}` : 'Voucher'} width={620}>
        {voucher ? <EditVoucher key={`${voucher.id}-${voucher.version}`} v={voucher} onClose={close} onSaved={() => { close(); void load(0); }} />
          : openErr ? <p role="alert" className="p-5 text-sm text-bad">{openErr}</p> : <div className="p-5"><Skeleton className="h-64 w-full" /></div>}
      </Sheet>
    </>
  );
}
