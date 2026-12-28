'use client';
import * as React from 'react';
import { ClipboardList, Plus, Trash2 } from 'lucide-react';
import { Amount, Badge, Banner, Button, Card, EmptyState, Field, Input, PageHeader, Select, Sheet, Skeleton, useToast } from '@ledgerlens/ui';
import { compareWithOrder, computeInvoice } from '../../data-entry/server/engine/orderConversion';
import { istDate } from '../../shared/ui/format';
import { api } from '../../shared/ui/fetch';
import { ConfirmDelete } from './confirm-delete';
import { useFresh } from './fresh';

// The shapes /api/my/orders answers with (data-entry/server/ownerOrders.ts).
type Source = 'document' | 'voucher';
type Status = 'pending' | 'partial' | 'converted' | 'not_read';
type Row = { source: Source; refId: string; number: string; date: string | null; party: string; read: boolean; orderValuePaise: number; remainingPaise: number; status: Status; invoices: number };
type List = { items: Row[]; suppliers: string[]; products: string[] };
type OrderLine = { description: string; hsn: string; unit: string; qtyMilli: number; ratePaise: number; discountPaise: number; gstRateBp: number; amountPaise: number };
type Order = {
  order: { source: Source; refId: string; number: string; date: string | null; party: string; read: boolean; lines: OrderLine[]; charges: { label: string; amountPaise: number; gstRateBp: number }[] };
  balance: { lines: { index: number; orderedQtyMilli: number; billedQtyMilli: number; remainingQtyMilli: number; orderedPaise: number; billedPaise: number }[]; orderedPaise: number; billedPaise: number; remainingPaise: number; status: 'pending' | 'partial' | 'converted' };
  conversions: { id: string; invoiceNumber: string; invoiceDate: string; invoiceStatus: string; totalPaise: number }[];
  interState: boolean | null;
};

const STATUS: Record<Status, [string, 'warn' | 'info' | 'ok' | 'neutral']> = {
  pending: ['Not billed yet', 'warn'], partial: ['Partly billed', 'info'], converted: ['Fully billed', 'ok'], not_read: ['Not read yet', 'neutral'],
};
const GST = [0, 500, 1200, 1800, 2800, 4000];
const today = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
const day = (d: string | null) => (d ? istDate(`${d}T00:00:00+05:30`) : '—');
const newKey = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
/** A typed number in thousandths or hundredths ("1,250.5"), or null when it is not one. */
const parsed = (s: string, places: 2 | 3): number | null => {
  const m = /^(\d{1,9})(?:\.(\d{1,3}))?$/.exec(s.replace(/[,\s₹]/g, ''));
  if (!m || (m[2] ?? '').length > places) return null;
  return Number(m[1]) * 10 ** places + Number((m[2] ?? '').padEnd(places, '0'));
};
const rupees = (p: number) => (p % 100 ? (p / 100).toFixed(2) : String(p / 100));
const qty = (m: number) => String(m / 1000);

type Line = { key: string; orderLine: number | null; description: string; hsn: string; unit: string; qty: string; rate: string; discountPaise: number; orderedQtyMilli?: number; gst: number };
const blank = (): Line => ({ key: newKey(), orderLine: null, description: '', hsn: '', unit: '', qty: '1', rate: '', discountPaise: 0, gst: 0 });
const draft = (l: Line) => {
  const qtyMilli = parsed(l.qty, 3) ?? 0;
  // A discount printed for the whole ordered quantity is kept only when all of it is billed.
  return { orderLine: l.orderLine, description: l.description.trim(), hsn: l.hsn, unit: l.unit, qtyMilli, ratePaise: parsed(l.rate, 2) ?? 0, discountPaise: l.orderedQtyMilli === qtyMilli ? l.discountPaise : 0, gstRateBp: l.gst, cessPaise: 0 };
};
const lineError = (lines: Line[]) => {
  if (!lines.length) return 'Add at least one item';
  const i = lines.findIndex((l) => !l.description.trim() || !(parsed(l.qty, 3) ?? 0) || !(parsed(l.rate, 2) ?? 0));
  return i < 0 ? null : `Item ${i + 1}: enter the name, quantity and rate`;
};

/** The items of an order or a bill: name, quantity, rate, GST. */
function Lines({ lines, onChange, products }: { lines: Line[]; onChange: (l: Line[]) => void; products: string[] }) {
  const set = (key: string, p: Partial<Line>) => onChange(lines.map((l) => (l.key === key ? { ...l, ...p } : l)));
  return (
    <div className="flex flex-col gap-3">
      <datalist id="po-products">{products.map((p) => <option key={p} value={p} />)}</datalist>
      {lines.map((l, i) => {
        const d = draft(l);
        return (
          <div key={l.key} className="rounded-[var(--radius-sm)] border border-line p-3">
            <div className="flex items-end gap-2">
              <div className="min-w-0 flex-1"><Field label={`Item ${i + 1}`} htmlFor={`d-${l.key}`}><Input id={`d-${l.key}`} list="po-products" maxLength={200} value={l.description} onChange={(e) => set(l.key, { description: e.target.value })} /></Field></div>
              <Button type="button" variant="ghost" aria-label={`Remove item ${i + 1}`} disabled={lines.length <= 1} onClick={() => onChange(lines.filter((x) => x.key !== l.key))}><Trash2 size={16} /></Button>
            </div>
            <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Field label="Quantity" htmlFor={`q-${l.key}`}><Input id={`q-${l.key}`} inputMode="decimal" className="num" value={l.qty} onChange={(e) => set(l.key, { qty: e.target.value })} /></Field>
              <Field label="Rate (₹)" htmlFor={`r-${l.key}`}><Input id={`r-${l.key}`} inputMode="decimal" className="num" value={l.rate} onChange={(e) => set(l.key, { rate: e.target.value })} /></Field>
              <Field label="GST" htmlFor={`g-${l.key}`}>
                <Select id={`g-${l.key}`} value={String(l.gst)} onChange={(e) => set(l.key, { gst: Number(e.target.value) })}>
                  {[...new Set([...GST, l.gst])].sort((a, b) => a - b).map((g) => <option key={g} value={g}>{g ? `${g / 100}%` : 'No GST'}</option>)}
                </Select>
              </Field>
              <div className="flex flex-col gap-1.5 text-right"><span className="text-[13px] text-text-3">Amount</span><span className="pt-2 text-sm"><Amount paise={Math.round((d.qtyMilli * d.ratePaise) / 1000) - d.discountPaise} /></span></div>
            </div>
          </div>
        );
      })}
      <Button type="button" variant="ghost" size="sm" className="self-start" onClick={() => onChange([...lines, blank()])}><Plus size={16} /> Add an item</Button>
    </div>
  );
}

function Totals({ calc }: { calc: ReturnType<typeof computeInvoice> }) {
  const t = calc.totals, gst = t.cgstPaise + t.sgstPaise + t.igstPaise;
  const rows: [string, number][] = [['Items', t.linesTaxablePaise], ...(t.chargesPaise ? [['Other charges', t.chargesPaise] as [string, number]] : []), ...(gst ? [['GST', gst] as [string, number]] : []), ...(t.roundOffPaise ? [['Round off', t.roundOffPaise] as [string, number]] : [])];
  return (
    <dl className="ml-auto grid w-full max-w-[280px] grid-cols-2 gap-y-1 text-sm">
      {rows.map(([k, v]) => <React.Fragment key={k}><dt className="text-text-3">{k}</dt><dd className="text-right"><Amount paise={v} /></dd></React.Fragment>)}
      <dt className="border-t border-line pt-1 font-semibold">Total</dt><dd className="border-t border-line pt-1 text-right font-semibold"><Amount paise={t.totalPaise} /></dd>
    </dl>
  );
}

function NewOrder({ list, onSaved, onClose }: { list: List; onSaved: () => void; onClose: () => void }) {
  const toast = useToast();
  const [supplier, setSupplier] = React.useState('');
  const [number, setNumber] = React.useState('');
  const [date, setDate] = React.useState(today);
  const [note, setNote] = React.useState('');
  const [lines, setLines] = React.useState<Line[]>(() => [blank()]);
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const bad = !supplier.trim() ? 'Enter the supplier' : !date ? 'Enter the date' : lineError(lines);
    setErr(bad);
    if (bad) return;
    setBusy(true);
    try {
      const r = await api<{ number: string }>('/api/my/orders', { method: 'POST', json: { supplier, number: number.trim() || undefined, date, note: note.trim() || undefined, lines: lines.map(draft).map(({ description, qtyMilli, ratePaise, gstRateBp }) => ({ description, qtyMilli, ratePaise, gstRateBp })) } });
      toast({ text: `${r.number} saved` });
      onSaved();
    } catch (x) {
      setErr((x as Error).message);
      setBusy(false);
    }
  };
  return (
    <form onSubmit={save} className="flex flex-col gap-4 p-5">
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Supplier" htmlFor="po-s"><Input id="po-s" list="po-suppliers" maxLength={100} value={supplier} onChange={(e) => setSupplier(e.target.value)} /></Field>
        <Field label="Date" htmlFor="po-d"><Input id="po-d" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        <Field label="PO number" htmlFor="po-n"><Input id="po-n" maxLength={50} placeholder="Automatic" value={number} onChange={(e) => setNumber(e.target.value)} /></Field>
      </div>
      <datalist id="po-suppliers">{list.suppliers.map((s) => <option key={s} value={s} />)}</datalist>
      <Lines lines={lines} onChange={setLines} products={list.products} />
      <Totals calc={computeInvoice(lines.map(draft), [], false, 0)} />
      <Field label="Note" htmlFor="po-note"><Input id="po-note" maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      <p className="text-[13px] text-text-3">An order moves no money. Your books change only when you make a purchase invoice from it.</p>
      {err ? <p role="alert" className="text-sm text-bad">{err}</p> : null}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
        <Button type="submit" variant="primary" loading={busy} disabled={busy}>Save order</Button>
      </div>
    </form>
  );
}

type Charge = { key: string; label: string; amount: string; gst: number };

function Convert({ d, list, onSaved, onClose }: { d: Order; list: List; onSaved: () => void; onClose: () => void }) {
  const toast = useToast();
  const [key] = React.useState(newKey);
  const [supplier, setSupplier] = React.useState(d.order.party);
  const [billNo, setBillNo] = React.useState('');
  const [billDate, setBillDate] = React.useState(today);
  const [otherState, setOtherState] = React.useState<'' | 'same' | 'other'>('');
  const [reason, setReason] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  // Filled in with what is still left on the order; the user corrects it to what the bill says.
  const [lines, setLines] = React.useState<Line[]>(() => {
    const left = d.order.lines.flatMap((l, i) => {
      const q = d.balance.lines[i]?.remainingQtyMilli ?? 0;
      return q > 0 ? [{ key: newKey(), orderLine: i, description: l.description, hsn: l.hsn, unit: l.unit, qty: qty(q), rate: rupees(l.ratePaise), discountPaise: l.discountPaise, orderedQtyMilli: l.qtyMilli, gst: l.gstRateBp }] : [];
    });
    return left.length ? left : [blank()];
  });
  const [charges, setCharges] = React.useState<Charge[]>(() => (d.conversions.length ? [] : d.order.charges.map((c) => ({ key: newKey(), label: c.label, amount: rupees(c.amountPaise), gst: c.gstRateBp }))));
  const drafts = lines.map(draft);
  const chargeDrafts = charges.map((c) => ({ label: c.label.trim(), ledgerId: '', amountPaise: parsed(c.amount, 2) ?? 0, gstRateBp: c.gst }));
  const taxed = drafts.some((l) => l.gstRateBp) || chargeDrafts.some((c) => c.gstRateBp);
  const askState = taxed && (d.interState === null || supplier.trim().toLowerCase() !== d.order.party.trim().toLowerCase());
  const inter = askState ? otherState === 'other' : (d.interState ?? false);
  const calc = computeInvoice(drafts, chargeDrafts, inter);
  const cmp = compareWithOrder(d.order, d.balance, calc, inter);
  const over = cmp.exceedsQuantity || cmp.exceedsValue;

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const bad = !supplier.trim() ? 'Enter the supplier' : !billNo.trim() ? "Enter the supplier's bill number" : !billDate ? 'Enter the bill date' : lineError(lines)
      ?? (chargeDrafts.some((c) => !c.label || !c.amountPaise) ? 'Enter a name and an amount for every charge' : askState && !otherState ? 'Choose which state the supplier is in' : over && !reason.trim() ? 'This is more than what is left on the order. Correct it, or write the reason.' : null);
    setErr(bad);
    if (bad) return;
    setBusy(true);
    try {
      await api(`/api/my/orders/${d.order.source}/${d.order.refId}`, { method: 'POST', json: { key, supplier, billNo, billDate, otherState: askState ? otherState === 'other' : null, reason: over ? reason : null, lines: drafts, charges: chargeDrafts.map(({ label, amountPaise, gstRateBp }) => ({ label, amountPaise, gstRateBp })) } });
      toast({ text: `Purchase invoice ${billNo.trim()} saved` });
      onSaved();
    } catch (x) {
      setErr((x as Error).message);
      setBusy(false);
    }
  };
  const setCharge = (k: string, p: Partial<Charge>) => setCharges((cs) => cs.map((c) => (c.key === k ? { ...c, ...p } : c)));

  return (
    <form onSubmit={save} className="flex flex-col gap-4">
      <h3 className="text-[15px] font-semibold">New purchase invoice from {d.order.number}</h3>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Supplier" htmlFor="pi-s"><Input id="pi-s" list="po-suppliers" maxLength={100} value={supplier} onChange={(e) => setSupplier(e.target.value)} /></Field>
        <Field label="Supplier's bill no." htmlFor="pi-n"><Input id="pi-n" maxLength={100} value={billNo} onChange={(e) => setBillNo(e.target.value)} /></Field>
        <Field label="Bill date" htmlFor="pi-d"><Input id="pi-d" type="date" value={billDate} onChange={(e) => setBillDate(e.target.value)} /></Field>
      </div>
      <datalist id="po-suppliers">{list.suppliers.map((s) => <option key={s} value={s} />)}</datalist>
      <Lines lines={lines} onChange={setLines} products={list.products} />
      {charges.map((c, i) => (
        <div key={c.key} className="grid grid-cols-[1fr_110px_auto] items-end gap-2">
          <Field label="Charge" htmlFor={`c-${c.key}`}><Input id={`c-${c.key}`} maxLength={100} placeholder="Freight" value={c.label} onChange={(e) => setCharge(c.key, { label: e.target.value })} /></Field>
          <Field label="Amount (₹)" htmlFor={`a-${c.key}`}><Input id={`a-${c.key}`} inputMode="decimal" className="num" value={c.amount} onChange={(e) => setCharge(c.key, { amount: e.target.value })} /></Field>
          <Button type="button" variant="ghost" aria-label={`Remove charge ${i + 1}`} onClick={() => setCharges((cs) => cs.filter((x) => x.key !== c.key))}><Trash2 size={16} /></Button>
        </div>
      ))}
      <Button type="button" variant="ghost" size="sm" className="self-start" onClick={() => setCharges((cs) => [...cs, { key: newKey(), label: '', amount: '', gst: 0 }])}><Plus size={16} /> Add freight or another charge</Button>
      {askState ? (
        <Field label="Supplier's state (for GST)" htmlFor="pi-st">
          <Select id="pi-st" className="sm:w-72" value={otherState} onChange={(e) => setOtherState(e.target.value as typeof otherState)}>
            <option value="">Choose</option><option value="same">Same state as my business</option><option value="other">Another state</option>
          </Select>
        </Field>
      ) : null}
      <Totals calc={calc} />
      {over ? <Field label="This is more than what is left on the order. Why?" htmlFor="pi-r"><Input id="pi-r" maxLength={500} placeholder="e.g. 2 extra came, accepted" value={reason} onChange={(e) => setReason(e.target.value)} /></Field> : null}
      {err ? <p role="alert" className="text-sm text-bad">{err}</p> : null}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
        <Button type="submit" variant="primary" loading={busy} disabled={busy}>Save purchase invoice</Button>
      </div>
    </form>
  );
}

function OrderView({ d, list, onChanged, onDelete }: { d: Order; list: List; onChanged: () => void; onDelete: () => void }) {
  const toast = useToast();
  const [making, setMaking] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const live = d.conversions.filter((c) => c.invoiceStatus === 'active');
  if (!d.order.read) {
    return (
      <div className="flex flex-col items-start gap-3 p-5 text-sm">
        <p>The items on this order have not been read yet.</p>
        <Button variant="primary" loading={busy} disabled={busy} onClick={async () => {
          setBusy(true);
          try { await api(`/api/my/orders/document/${d.order.refId}/read`, { method: 'POST' }); toast({ text: 'Reading it now. Open it again in a minute.' }); } catch (e) { toast({ text: (e as Error).message }); setBusy(false); }
        }}>Read it now</Button>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-5 p-5">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <Badge tone={STATUS[d.balance.status][1]}>{STATUS[d.balance.status][0]}</Badge>
        <span>{d.order.party || '—'}</span><span className="text-text-3">{day(d.order.date)}</span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-left text-[12px] text-text-3"><tr><th className="py-2 pr-3 font-normal">Item</th><th className="px-3 py-2 text-right font-normal">Ordered</th><th className="px-3 py-2 text-right font-normal">Billed</th><th className="px-3 py-2 text-right font-normal">Left</th><th className="px-3 py-2 text-right font-normal">Rate</th><th className="py-2 pl-3 text-right font-normal">Amount</th></tr></thead>
          <tbody>
            {d.order.lines.map((l, i) => (
              <tr key={i} className="border-t border-line">
                <td className="py-2 pr-3">{l.description}{l.gstRateBp ? <span className="text-text-3"> · GST {l.gstRateBp / 100}%</span> : null}</td>
                <td className="num px-3 py-2 text-right">{qty(l.qtyMilli)}</td><td className="num px-3 py-2 text-right">{qty(d.balance.lines[i]!.billedQtyMilli)}</td><td className="num px-3 py-2 text-right font-medium">{qty(d.balance.lines[i]!.remainingQtyMilli)}</td>
                <td className="px-3 py-2 text-right"><Amount paise={l.ratePaise} /></td><td className="py-2 pl-3 text-right"><Amount paise={l.amountPaise} /></td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-2 text-[13px] text-text-2">Order <Amount paise={d.balance.orderedPaise} /> · billed <Amount paise={d.balance.billedPaise} /> · left <Amount paise={d.balance.remainingPaise} /> (before GST)</p>
      </div>
      <div>
        <h3 className="mb-1 text-[15px] font-semibold">Purchase invoices made from it</h3>
        {live.length ? live.map((c) => (
          <p key={c.id} className="flex justify-between gap-3 border-t border-line py-2 text-sm"><span>{c.invoiceNumber} <span className="text-text-3">· {day(c.invoiceDate)}</span></span><Amount paise={c.totalPaise} /></p>
        )) : <p className="text-sm text-text-3">None yet.</p>}
      </div>
      {making ? <Convert d={d} list={list} onClose={() => setMaking(false)} onSaved={onChanged} /> : (
        <div className="flex justify-end gap-2">
          {d.order.source === 'voucher' && !live.length ? <Button variant="ghost" onClick={onDelete}><Trash2 size={15} /> Delete order</Button> : null}
          <Button variant="primary" onClick={() => setMaking(true)}>Make purchase invoice</Button>
        </div>
      )}
    </div>
  );
}

/** User login · Orders: purchase orders, and the purchase invoices made from them. The order always stays here. */
export function OwnerOrders() {
  const [list, setList] = React.useState<List | null>(null);
  const [err, setErr] = React.useState<string | null>(null);
  const [adding, setAdding] = React.useState(false);
  const [open, setOpen] = React.useState<Row | null>(null);
  const [order, setOrder] = React.useState<Order | null>(null);
  const [openErr, setOpenErr] = React.useState<string | null>(null);
  const [gone, setGone] = React.useState<Row | null>(null);
  const [turn, setTurn] = React.useState(0);
  const wanted = React.useRef('');
  const load = React.useCallback(async () => {
    try { setList(await api<List>('/api/my/orders')); setErr(null); } catch (e) { setErr((e as Error).message); }
  }, []);
  React.useEffect(() => { void load(); }, [load]);
  useFresh(() => void load());
  const show = async (r: Row) => {
    wanted.current = r.refId;
    setOpen(r); setOrder(null); setOpenErr(null);
    try {
      const d = await api<Order>(`/api/my/orders/${r.source}/${r.refId}`);
      if (wanted.current === r.refId) { setOrder(d); setTurn((n) => n + 1); }
    } catch (e) { if (wanted.current === r.refId) setOpenErr((e as Error).message); }
  };
  const close = () => { wanted.current = ''; setOpen(null); };

  return (
    <>
      <PageHeader title="Orders" meta="Your purchase orders. Make a purchase invoice from one when the bill comes; the order stays here." actions={<Button variant="primary" onClick={() => setAdding(true)} disabled={!list}><Plus size={16} /> New purchase order</Button>} />
      {err ? <Banner tone="bad">{err}</Banner> : null}
      {!list ? (err ? null : <Skeleton className="h-64 w-full" />) : !list.items.length ? (
        <EmptyState icon={<ClipboardList size={22} />} title="No purchase orders yet" body="Write one with New purchase order. It moves no money until you make a purchase invoice from it." />
      ) : (
        <Card className="overflow-hidden p-0">
          <div className="overflow-x-auto">
            <table className="w-full text-sm sm:min-w-[720px]">
              <thead className="text-left text-[12px] text-text-3">
                <tr>
                  <th className="px-4 py-2.5 font-normal">Order</th><th className="hidden px-3 py-2.5 font-normal sm:table-cell">Date</th><th className="px-3 py-2.5 font-normal">Supplier</th>
                  <th className="hidden px-3 py-2.5 text-right font-normal sm:table-cell">Order value</th><th className="hidden px-3 py-2.5 text-right font-normal sm:table-cell">Left to bill</th><th className="px-3 py-2.5 font-normal">Status</th><th className="px-4 py-2.5"><span className="sr-only">Open</span></th>
                </tr>
              </thead>
              <tbody>
                {list.items.map((r) => (
                  <tr key={r.refId} className="border-t border-line hover:bg-surface-2">
                    <td className="max-w-[200px] truncate px-4 py-2.5 font-medium">{r.number}</td><td className="hidden whitespace-nowrap px-3 py-2.5 sm:table-cell">{day(r.date)}</td><td className="px-3 py-2.5">{r.party || '—'}</td>
                    <td className="hidden px-3 py-2.5 text-right sm:table-cell"><Amount paise={r.orderValuePaise} /></td><td className="hidden px-3 py-2.5 text-right sm:table-cell"><Amount paise={r.remainingPaise} /></td>
                    <td className="px-3 py-2.5"><Badge tone={STATUS[r.status][1]}>{STATUS[r.status][0]}</Badge></td>
                    <td className="px-4 py-1.5 text-right"><Button variant="ghost" size="sm" aria-label={`Open ${r.number}`} onClick={() => void show(r)}>Open</Button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
      <Sheet open={adding} onOpenChange={setAdding} title="New purchase order" width={720}>
        {list ? <NewOrder list={list} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); void load(); }} /> : null}
      </Sheet>
      <Sheet open={!!open} onOpenChange={(o) => { if (!o) close(); }} title={open ? `Purchase order ${open.number}` : 'Purchase order'} width={720}>
        {order && open && list ? <OrderView key={turn} d={order} list={list} onDelete={() => { setGone(open); close(); }} onChanged={() => { void show(open); void load(); }} />
          : openErr ? <p role="alert" className="p-5 text-sm text-bad">{openErr}</p> : <div className="p-5"><Skeleton className="h-64 w-full" /></div>}
      </Sheet>
      <ConfirmDelete
        target={gone ? { url: `/api/my/orders/voucher/${gone.refId}`, title: `Delete order ${gone.number}?`, what: gone.party || gone.number, note: 'The order is removed from this page. Your books do not change.' } : null}
        onClose={() => setGone(null)} onDeleted={() => void load()} />
    </>
  );
}
