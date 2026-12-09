import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2, RotateCcw } from 'lucide-react';
import { Button } from '../components/Button';
import { PickList } from '../components/PickList';
import { useToast } from '../components/Toast';
import { confirmAction } from '../components/ConfirmDialog';
import { bookkeepingAccountingApi, bookkeepingApi, type BookkeepingLedger, type OrderDetail } from '../lib/bookkeeping';
import { Money, Panel, Loading, ErrorNote } from '../ui';
import type { ApiError } from '../lib/api';
import { istToday } from '../lib/dates';
import { stateCodeOf } from '../lib/gst-states';
import { NOTE_SIDES, isInterState, ROUND_OFF_LIMIT_PAISE } from '../../server/engine/voucherMath';
import { compareWithOrder, computeInvoice, type ChargeDraft, type InvoiceLineDraft } from '../../server/engine/orderConversion';

/**
 * Books → Purchase / Sales → Orders → one order → an editable invoice.
 * Select order → Convert → edit the invoice (prefilled, never assumed billed) → see order vs invoice → confirm → post.
 * The order is never changed; the invoice is an ordinary Purchase / Sales voucher.
 */
interface LineForm { key: string; orderLine: number | null; description: string; hsn: string; unit: string; qty: string; rate: string; discount: string; gst: string; cess: string }
interface ChargeForm { key: string; label: string; ledgerId: string; amount: string; gst: string }

const uid = () => Math.random().toString(36).slice(2, 9);
const n = (s: string) => { const v = Number(String(s).replace(/,/g, '')); return Number.isFinite(v) ? v : 0; };
const paise = (s: string) => Math.round(n(s) * 100);
const milli = (s: string) => Math.round(n(s) * 1000);
const rupees = (p: number) => (p / 100).toFixed(2);
const qtyText = (m: number) => String(m / 1000);
const inputCls = 'h-9 w-full px-2 text-13 border border-neutral-300 rounded bg-white focus:outline-none focus:border-gold';
const cellCls = 'h-8 w-full px-1.5 text-13 border border-neutral-200 rounded bg-white focus:outline-none focus:border-gold';

export function BookkeepingOrderConvert() {
  const { companyId = '', source = '', refId = '' } = useParams();
  const base = `/companies/${companyId}`;
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();

  const orderQ = useQuery({
    queryKey: ['tally.order', companyId, source, refId],
    queryFn: () => bookkeepingAccountingApi.order(companyId, source, refId),
    // A document being read: look again every few seconds until its lines are in.
    refetchInterval: (q) => (q.state.data && !q.state.data.order.read ? 4000 : false),
  });
  const ledgersQ = useQuery({ queryKey: ['tally.ledgers', companyId, ''], queryFn: () => bookkeepingApi.listLedgers(companyId) });
  const groupsQ = useQuery({ queryKey: ['tally.groups', companyId], queryFn: () => bookkeepingApi.listGroups(companyId) });

  const readOrder = useMutation({
    mutationFn: () => bookkeepingAccountingApi.readOrder(companyId, refId),
    onSuccess: () => toast.push('success', 'Reading the order — its lines appear here in a moment.'),
    onError: (e: ApiError) => toast.push('error', e.message),
  });

  if (orderQ.isLoading || ledgersQ.isLoading || groupsQ.isLoading) return <Loading />;
  if (orderQ.isError) return <ErrorNote message={(orderQ.error as Error).message} />;
  const d = orderQ.data!;
  const isPurchase = d.order.kind === 'purchase';
  const back = `${base}/${isPurchase ? 'purchase' : 'sales'}`;

  return (
    <div data-testid="tally-order-convert">
      <header className="mb-4">
        <Link to={back} className="text-12 text-neutral-500 hover:text-gold">← {isPurchase ? 'Purchase' : 'Sales'} · Orders</Link>
        <h2 className="text-16 font-semibold text-neutral-900 mt-1">
          {isPurchase ? 'Purchase order' : 'Sales order'} {d.order.number} → {isPurchase ? 'purchase invoice' : 'sales invoice'}
        </h2>
        <p className="text-12 text-neutral-500 mt-0.5">
          {d.order.date ?? 'date not read'} · {d.order.party || 'party not read'}
          {d.order.fileName ? <> · from the client&apos;s document <span className="text-neutral-700">{d.order.fileName}</span></> : ' · order voucher in Books'}
          {' · '}the order itself is never changed and never posts.
        </p>
      </header>

      <OrderSummary d={d} base={base} />

      {!d.order.read ? (
        <Panel className="mb-4">
          <div className="p-4 text-13 text-neutral-700 flex items-center gap-3 flex-wrap">
            The lines of this order have not been read yet.
            <Button size="sm" variant="primary" onClick={() => readOrder.mutate()} disabled={readOrder.isPending}>Read the order (one AI read)</Button>
          </div>
        </Panel>
      ) : (
        <InvoiceForm key={`${d.balance.billedPaise}`} d={d} ledgers={ledgersQ.data?.items ?? []} groups={groupsQ.data?.items ?? []} fullyConverted={d.balance.status === 'converted'} onPosted={async (id) => {
          await qc.invalidateQueries({ queryKey: ['tally.order', companyId] });
          await qc.invalidateQueries({ queryKey: ['tally.orders', companyId] });
          await qc.invalidateQueries({ queryKey: ['tally.vouchers', companyId] });
          navigate(`${base}/vouchers/${id}`);
        }} />
      )}
    </div>
  );
}

/** The order, what is left on it, and every invoice made from it (with its state in Books now). */
function OrderSummary({ d, base }: { d: OrderDetail; base: string }) {
  const statusLabel = { pending: 'Pending', partial: 'Partially converted', converted: 'Fully converted' }[d.balance.status];
  return (
    <div className="grid grid-cols-1 xl:grid-cols-2 gap-4 mb-4">
      <Panel title="Order" actions={<span className="text-12 font-medium text-neutral-700">{statusLabel}</span>}>
        <table className="w-full text-13">
          <thead><tr className="text-11 text-neutral-500 uppercase"><th className="text-left px-3 py-2">Item</th><th className="text-right px-3 py-2">Ordered</th><th className="text-right px-3 py-2">Billed</th><th className="text-right px-3 py-2">Left</th><th className="text-right px-3 py-2">Rate</th><th className="text-right px-3 py-2">Amount</th></tr></thead>
          <tbody>
            {d.order.lines.map((l, i) => {
              const b = d.balance.lines[i]!;
              return (
                <tr key={i} className="border-t border-neutral-100">
                  <td className="px-3 py-2">{l.description}{l.unit ? <span className="text-neutral-500"> ({l.unit})</span> : null}</td>
                  <td className="px-3 py-2 text-right">{qtyText(b.orderedQtyMilli)}</td>
                  <td className="px-3 py-2 text-right">{qtyText(b.billedQtyMilli)}</td>
                  <td className="px-3 py-2 text-right font-medium">{qtyText(b.remainingQtyMilli)}</td>
                  <td className="px-3 py-2 text-right"><Money paise={l.ratePaise} /></td>
                  <td className="px-3 py-2 text-right"><Money paise={l.amountPaise} /></td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr className="border-t border-neutral-200 text-12">
              <td className="px-3 py-2" colSpan={6}>
                Order value <Money paise={d.balance.orderedPaise} /> · invoiced <Money paise={d.balance.billedPaise} /> · left <span className="font-semibold"><Money paise={d.balance.remainingPaise} /></span> (before GST)
              </td>
            </tr>
          </tfoot>
        </table>
      </Panel>
      <Panel title="Invoices made from this order">
        {d.conversions.length === 0 ? <div className="px-3 py-6 text-13 text-neutral-500">None yet.</div> : (
          <table className="w-full text-13">
            <thead><tr className="text-11 text-neutral-500 uppercase"><th className="text-left px-3 py-2">Invoice</th><th className="text-left px-3 py-2">Date</th><th className="text-right px-3 py-2">Value</th><th className="text-left px-3 py-2">State</th></tr></thead>
            <tbody>
              {d.conversions.map((c) => (
                <tr key={c.id} className="border-t border-neutral-100">
                  <td className="px-3 py-2"><Link to={`${base}/vouchers/${c.invoiceVoucherId}`} className="text-neutral-900 hover:text-gold font-medium">{c.invoiceNumber}</Link></td>
                  <td className="px-3 py-2">{c.invoiceDate}</td>
                  <td className="px-3 py-2 text-right"><Money paise={c.totalPaise} /></td>
                  <td className="px-3 py-2 text-12">
                    {c.invoiceStatus === 'active' ? (c.altered ? 'Altered in Books — counted at its value now' : 'Posted') : c.invoiceStatus === 'cancelled' ? 'Cancelled — its quantity is back on the order' : 'Deleted'}
                    {c.overrideReason ? <span className="block text-neutral-500">Billed beyond the order: {c.overrideReason}</span> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>
    </div>
  );
}

function InvoiceForm({ d, ledgers, groups, onPosted, fullyConverted }: {
  d: OrderDetail; ledgers: BookkeepingLedger[]; groups: { id: string; name: string }[]; onPosted: (voucherId: string) => Promise<void>; fullyConverted?: boolean;
}) {
  const companyId = useParams().companyId ?? '';
  const toast = useToast();
  const isPurchase = d.order.kind === 'purchase';
  const sides = NOTE_SIDES[isPurchase ? 'purchase' : 'sales']!;
  const groupOf = (l: BookkeepingLedger) => groups.find((g) => g.id === l.group_id)?.name ?? '';

  // Prefilled from the order — what is still left on each line, at the order's rate. Everything stays editable.
  const [lines, setLines] = useState<LineForm[]>(() => d.order.lines
    .map((l, i) => ({ l, i, left: d.balance.lines[i]?.remainingQtyMilli ?? 0 }))
    .filter((x) => x.left > 0)
    .map(({ l, i, left }) => ({
      key: uid(), orderLine: i, description: l.description, hsn: l.hsn, unit: l.unit, qty: qtyText(left), rate: rupees(l.ratePaise),
      discount: l.discountPaise && left === l.qtyMilli ? rupees(l.discountPaise) : '', gst: l.gstRateBp ? String(l.gstRateBp / 100) : '', cess: '',
    })));
  const [charges, setCharges] = useState<ChargeForm[]>(() => d.conversions.length ? [] : d.order.charges.map((c) => ({ key: uid(), label: c.label, ledgerId: '', amount: rupees(c.amountPaise), gst: c.gstRateBp ? String(c.gstRateBp / 100) : '' })));
  const [partyLedgerId, setPartyLedgerId] = useState(d.order.partyLedgerId ?? '');
  const [tradeLedgerId, setTradeLedgerId] = useState(() => ledgers.find((l) => groupOf(l) === sides.tradeGroup)?.id ?? '');
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [invoiceDate, setInvoiceDate] = useState(istToday());
  const [placeOfSupply, setPlaceOfSupply] = useState(d.order.placeOfSupply);
  const [roundOff, setRoundOff] = useState<string | null>(null);
  const [override, setOverride] = useState('');
  const [narration, setNarration] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [idem] = useState(() => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${uid()}${uid()}`));
  useEffect(() => { if (!tradeLedgerId) setTradeLedgerId(ledgers.find((l) => groupOf(l) === sides.tradeGroup)?.id ?? ''); }, [ledgers]); // eslint-disable-line react-hooks/exhaustive-deps

  const party = ledgers.find((l) => l.id === partyLedgerId);
  const inter = isInterState({ flow: isPurchase ? 'inward' : 'outward', companyState: d.companyState || null, partyState: stateCodeOf(party) || null, placeOfSupply });
  const drafts: InvoiceLineDraft[] = lines.map((l) => ({
    orderLine: l.orderLine, description: l.description.trim(), hsn: l.hsn.trim(), unit: l.unit.trim(), qtyMilli: milli(l.qty), ratePaise: paise(l.rate),
    discountPaise: paise(l.discount), gstRateBp: Math.round(n(l.gst) * 100), cessPaise: paise(l.cess),
  }));
  const chargeDrafts: ChargeDraft[] = charges.map((c) => ({ label: c.label.trim(), ledgerId: c.ledgerId, amountPaise: paise(c.amount), gstRateBp: Math.round(n(c.gst) * 100) }));
  const calc = useMemo(() => computeInvoice(drafts, chargeDrafts, inter ?? false, roundOff == null ? null : paise(roundOff)), [JSON.stringify(drafts), JSON.stringify(chargeDrafts), inter, roundOff]); // eslint-disable-line react-hooks/exhaustive-deps
  const cmp = useMemo(() => compareWithOrder({ lines: d.order.lines }, d.balance, calc, inter ?? false), [calc, d, inter]);
  const exceeds = cmp.exceedsQuantity || cmp.exceedsValue;
  const t = calc.totals;

  const post = useMutation({
    mutationFn: () => bookkeepingAccountingApi.convertOrder(companyId, d.order.source, d.order.refId, {
      idempotency_key: idem, party_ledger_id: partyLedgerId, invoice_number: invoiceNumber.trim(), invoice_date: invoiceDate, place_of_supply: placeOfSupply.trim() || null,
      trade_ledger_id: tradeLedgerId, round_off_paise: roundOff == null ? null : paise(roundOff), override_reason: exceeds ? override.trim() : null, narration: narration.trim() || null,
      lines: drafts.map((l) => ({ order_line: l.orderLine, description: l.description, hsn: l.hsn, unit: l.unit, qty_milli: l.qtyMilli, rate_paise: l.ratePaise, discount_paise: l.discountPaise, gst_rate_bp: l.gstRateBp, cess_paise: l.cessPaise })),
      charges: chargeDrafts.map((c) => ({ label: c.label, ledger_id: c.ledgerId, amount_paise: c.amountPaise, gst_rate_bp: c.gstRateBp })),
    }),
    onSuccess: async (r) => {
      toast.push('success', `${isPurchase ? 'Purchase' : 'Sales'} invoice ${r.voucher.voucher_number} posted from ${d.order.number}.`);
      await onPosted(r.voucher.id);
    },
    onError: (e: ApiError) => setErr(e.message),
  });

  async function submit() {
    setErr(null);
    if (!partyLedgerId) return setErr(`Choose the ${isPurchase ? 'supplier' : 'customer'} ledger.`);
    if (!invoiceNumber.trim()) return setErr(isPurchase ? "Enter the supplier's bill number." : 'Enter the invoice number.');
    if (!tradeLedgerId) return setErr(`Choose the ${isPurchase ? 'purchase' : 'sales'} ledger.`);
    if (!drafts.length) return setErr('Add at least one line.');
    const bad = drafts.findIndex((l) => !l.description || l.qtyMilli <= 0);
    if (bad >= 0) return setErr(`Line ${bad + 1}: a description and a quantity are needed.`);
    if (chargeDrafts.some((c) => !c.ledgerId || !c.label || c.amountPaise <= 0)) return setErr('Every charge needs a description, a ledger and an amount.');
    if (Math.abs(t.roundOffPaise) > ROUND_OFF_LIMIT_PAISE) return setErr('Round-off cannot be more than ₹1.');
    if (exceeds && !override.trim()) return setErr('This invoice bills more than is left on the order: correct it, or give the reason below.');
    const ok = await confirmAction(`Post ${isPurchase ? 'purchase' : 'sales'} invoice ${invoiceNumber.trim()} for ₹${rupees(t.totalPaise)} to Books? The order ${d.order.number} stays as it is.`, { action: 'Post invoice' });
    if (ok) post.mutate();
  }

  const ledgerOptions = ledgers.map((l) => ({ value: l.id, label: l.name }));
  const setLine = (key: string, patch: Partial<LineForm>) => setLines((s) => s.map((x) => (x.key === key ? { ...x, ...patch } : x)));
  const setCharge = (key: string, patch: Partial<ChargeForm>) => setCharges((s) => s.map((x) => (x.key === key ? { ...x, ...patch } : x)));

  return (
    <>
      {fullyConverted ? (
        <div className="mb-3 bg-neutral-50 border border-neutral-200 rounded p-3 text-13 text-neutral-700">
          Everything on this order has been invoiced. Another invoice from it needs a reason (billed beyond the order).
        </div>
      ) : null}
      {err ? <div className="mb-3"><ErrorNote message={err} /></div> : null}

      <Panel title={`${isPurchase ? 'Purchase' : 'Sales'} invoice`} className="mb-3">
        <div className="p-3 grid grid-cols-1 md:grid-cols-3 gap-3">
          <Field label={isPurchase ? 'Supplier' : 'Customer'} required>
            <PickList value={partyLedgerId} onChange={setPartyLedgerId} options={ledgerOptions} className={inputCls} placeholder={d.order.party ? `Not in Books: ${d.order.party}` : 'Select…'} />
          </Field>
          <Field label={isPurchase ? "Supplier's bill number" : 'Invoice number'} required>
            <input value={invoiceNumber} onChange={(e) => setInvoiceNumber(e.target.value)} className={inputCls} placeholder="As on the actual invoice" />
          </Field>
          <Field label="Invoice date" required>
            <input type="date" value={invoiceDate} onChange={(e) => setInvoiceDate(e.target.value)} className={inputCls} />
          </Field>
          <Field label={isPurchase ? 'Purchase ledger' : 'Sales ledger'} required>
            <PickList value={tradeLedgerId} onChange={setTradeLedgerId} options={ledgers.filter((l) => groupOf(l) === sides.tradeGroup).map((l) => ({ value: l.id, label: l.name }))} className={inputCls} />
          </Field>
          <Field label="Place of supply">
            <input value={placeOfSupply} onChange={(e) => setPlaceOfSupply(e.target.value)} className={inputCls} placeholder="State or code (e.g. 33)" />
          </Field>
          <Field label={isPurchase ? 'Purchase order' : 'Sales order'}>
            <input value={d.order.number} readOnly className={`${inputCls} bg-neutral-50`} />
          </Field>
        </div>
        {inter == null && drafts.some((l) => l.gstRateBp) ? (
          <div className="px-3 pb-3 text-12 text-danger">Set the party&apos;s GSTIN or the place of supply: CGST/SGST or IGST cannot be decided yet.</div>
        ) : null}
      </Panel>

      <Panel title="Lines" className="mb-3" actions={
        <button type="button" className="text-12 text-gold hover:underline inline-flex items-center gap-1"
          onClick={() => setLines((s) => [...s, { key: uid(), orderLine: null, description: '', hsn: '', unit: '', qty: '1', rate: '', discount: '', gst: '', cess: '' }])}>
          <Plus size={12} /> Add line
        </button>
      }>
        <div className="overflow-x-auto">
          <table className="w-full text-13 min-w-[980px]">
            <thead><tr className="text-11 text-neutral-500 uppercase">
              <th className="text-left px-2 py-2 w-[26%]">Description</th><th className="px-2 py-2">HSN</th><th className="px-2 py-2">Unit</th><th className="px-2 py-2">Qty</th><th className="px-2 py-2">Rate</th>
              <th className="px-2 py-2">Discount ₹</th><th className="px-2 py-2">GST %</th><th className="px-2 py-2">Cess ₹</th><th className="text-right px-2 py-2">Taxable</th><th className="text-right px-2 py-2">GST</th><th />
            </tr></thead>
            <tbody>
              {lines.map((l, i) => {
                const c = calc.lines[i]!;
                return (
                  <tr key={l.key} className="border-t border-neutral-100">
                    <td className="px-2 py-1">
                      <input value={l.description} onChange={(e) => setLine(l.key, { description: e.target.value })} className={cellCls} />
                      <span className="text-11 text-neutral-500">{l.orderLine == null ? 'Added — not on the order' : `Order line ${l.orderLine + 1}`}</span>
                    </td>
                    <td className="px-2 py-1"><input value={l.hsn} onChange={(e) => setLine(l.key, { hsn: e.target.value })} className={cellCls} /></td>
                    <td className="px-2 py-1"><input value={l.unit} onChange={(e) => setLine(l.key, { unit: e.target.value })} className={cellCls} /></td>
                    <td className="px-2 py-1"><input value={l.qty} onChange={(e) => setLine(l.key, { qty: e.target.value })} className={`${cellCls} text-right`} inputMode="decimal" /></td>
                    <td className="px-2 py-1"><input value={l.rate} onChange={(e) => setLine(l.key, { rate: e.target.value })} className={`${cellCls} text-right`} inputMode="decimal" /></td>
                    <td className="px-2 py-1"><input value={l.discount} onChange={(e) => setLine(l.key, { discount: e.target.value })} className={`${cellCls} text-right`} inputMode="decimal" /></td>
                    <td className="px-2 py-1"><input value={l.gst} onChange={(e) => setLine(l.key, { gst: e.target.value })} className={`${cellCls} text-right`} inputMode="decimal" /></td>
                    <td className="px-2 py-1"><input value={l.cess} onChange={(e) => setLine(l.key, { cess: e.target.value })} className={`${cellCls} text-right`} inputMode="decimal" /></td>
                    <td className="px-2 py-1 text-right"><Money paise={c.taxablePaise} /></td>
                    <td className="px-2 py-1 text-right"><Money paise={c.cgstPaise + c.sgstPaise + c.igstPaise + c.cessPaise} /></td>
                    <td className="px-2 py-1 text-right">
                      <button type="button" aria-label="Remove line" onClick={() => setLines((s) => s.filter((x) => x.key !== l.key))} className="text-neutral-400 hover:text-danger"><Trash2 size={14} /></button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Panel>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4 mb-3">
        <Panel title="Other charges (freight, packing…)" actions={
          <button type="button" className="text-12 text-gold hover:underline inline-flex items-center gap-1"
            onClick={() => setCharges((s) => [...s, { key: uid(), label: '', ledgerId: '', amount: '', gst: '' }])}><Plus size={12} /> Add charge</button>
        }>
          {charges.length === 0 ? <div className="px-3 py-4 text-13 text-neutral-500">None.</div> : (
            <table className="w-full text-13">
              <thead><tr className="text-11 text-neutral-500 uppercase"><th className="text-left px-2 py-2">Charge</th><th className="text-left px-2 py-2">Ledger</th><th className="px-2 py-2">Amount ₹</th><th className="px-2 py-2">GST %</th><th /></tr></thead>
              <tbody>
                {charges.map((c) => (
                  <tr key={c.key} className="border-t border-neutral-100">
                    <td className="px-2 py-1"><input value={c.label} onChange={(e) => setCharge(c.key, { label: e.target.value })} className={cellCls} /></td>
                    <td className="px-2 py-1"><PickList value={c.ledgerId} onChange={(v) => setCharge(c.key, { ledgerId: v })} options={ledgerOptions} className={cellCls} /></td>
                    <td className="px-2 py-1"><input value={c.amount} onChange={(e) => setCharge(c.key, { amount: e.target.value })} className={`${cellCls} text-right`} inputMode="decimal" /></td>
                    <td className="px-2 py-1"><input value={c.gst} onChange={(e) => setCharge(c.key, { gst: e.target.value })} className={`${cellCls} text-right`} inputMode="decimal" /></td>
                    <td className="px-2 py-1 text-right"><button type="button" aria-label="Remove charge" onClick={() => setCharges((s) => s.filter((x) => x.key !== c.key))} className="text-neutral-400 hover:text-danger"><Trash2 size={14} /></button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Panel>

        <Panel title="Totals">
          <dl className="p-3 text-13 grid grid-cols-2 gap-y-1.5">
            <dt className="text-neutral-500">Lines (before GST)</dt><dd className="text-right"><Money paise={t.linesTaxablePaise} /></dd>
            <dt className="text-neutral-500">Charges</dt><dd className="text-right"><Money paise={t.chargesPaise} /></dd>
            {t.cgstPaise ? <><dt className="text-neutral-500">CGST</dt><dd className="text-right"><Money paise={t.cgstPaise} /></dd></> : null}
            {t.sgstPaise ? <><dt className="text-neutral-500">SGST</dt><dd className="text-right"><Money paise={t.sgstPaise} /></dd></> : null}
            {t.igstPaise ? <><dt className="text-neutral-500">IGST</dt><dd className="text-right"><Money paise={t.igstPaise} /></dd></> : null}
            {t.cessPaise ? <><dt className="text-neutral-500">Cess</dt><dd className="text-right"><Money paise={t.cessPaise} /></dd></> : null}
            <dt className="text-neutral-500 flex items-center gap-1">Round-off
              {roundOff != null ? <button type="button" title="Back to the nearest rupee" onClick={() => setRoundOff(null)} className="text-neutral-400 hover:text-gold"><RotateCcw size={11} /></button> : null}
            </dt>
            <dd className="text-right"><input value={roundOff ?? rupees(t.suggestedRoundOffPaise)} onChange={(e) => setRoundOff(e.target.value)} className={`${cellCls} text-right w-24 inline-block`} inputMode="decimal" /></dd>
            <dt className="font-semibold text-neutral-900 border-t border-neutral-200 pt-1.5">Invoice total</dt><dd className="text-right font-semibold border-t border-neutral-200 pt-1.5"><Money paise={t.totalPaise} /></dd>
          </dl>
          <div className="px-3 pb-3">
            <Field label="Narration (optional)"><input value={narration} onChange={(e) => setNarration(e.target.value)} className={inputCls} /></Field>
          </div>
        </Panel>
      </div>

      <Panel title="Order vs this invoice — check before posting" className="mb-3">
        <div className="overflow-x-auto">
          <table className="w-full text-13 min-w-[820px]">
            <thead><tr className="text-11 text-neutral-500 uppercase">
              <th className="text-left px-3 py-2">Item</th><th className="text-right px-3 py-2">Ordered</th><th className="text-right px-3 py-2">Left before</th><th className="text-right px-3 py-2">Billing now</th>
              <th className="text-right px-3 py-2">Left after</th><th className="text-right px-3 py-2">Order rate</th><th className="text-right px-3 py-2">Invoice rate</th><th className="text-right px-3 py-2">Order amount</th><th className="text-right px-3 py-2">Invoice amount</th>
            </tr></thead>
            <tbody>
              {cmp.rows.map((r, i) => (
                <tr key={i} className={`border-t border-neutral-100 ${r.exceeds ? 'bg-red-50' : ''}`}>
                  <td className="px-3 py-1.5">{r.description}<span className="block text-11 text-neutral-500">{r.kind === 'added' ? 'Added — not on the order' : r.kind === 'not_billed' ? 'Not billed on this invoice' : r.exceeds ? 'More than is left on the order' : ''}</span></td>
                  <td className="px-3 py-1.5 text-right">{r.orderedQtyMilli == null ? '—' : qtyText(r.orderedQtyMilli)}</td>
                  <td className="px-3 py-1.5 text-right">{r.remainingBeforeQtyMilli == null ? '—' : qtyText(r.remainingBeforeQtyMilli)}</td>
                  <td className="px-3 py-1.5 text-right">{r.billedQtyMilli == null ? '—' : qtyText(r.billedQtyMilli)}</td>
                  <td className="px-3 py-1.5 text-right">{r.remainingAfterQtyMilli == null ? '—' : qtyText(r.remainingAfterQtyMilli)}</td>
                  <td className="px-3 py-1.5 text-right">{r.orderRatePaise == null ? '—' : <Money paise={r.orderRatePaise} />}</td>
                  <td className={`px-3 py-1.5 text-right ${r.orderRatePaise != null && r.invoiceRatePaise != null && r.orderRatePaise !== r.invoiceRatePaise ? 'text-danger font-medium' : ''}`}>{r.invoiceRatePaise == null ? '—' : <Money paise={r.invoiceRatePaise} />}</td>
                  <td className="px-3 py-1.5 text-right">{r.orderAmountPaise == null ? '—' : <Money paise={r.orderAmountPaise} />}</td>
                  <td className="px-3 py-1.5 text-right">{r.invoiceAmountPaise == null ? '—' : <Money paise={r.invoiceAmountPaise} />}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t border-neutral-200 text-12">
                <td className="px-3 py-2" colSpan={9}>
                  Order value <Money paise={cmp.orderValuePaise} /> · left before <Money paise={cmp.remainingBeforePaise} /> · this invoice <Money paise={cmp.invoiceValuePaise} /> · left after <span className="font-semibold"><Money paise={cmp.remainingAfterPaise} /></span>
                  {' '}· GST at the order&apos;s rates <Money paise={cmp.orderTaxPaise} /> vs this invoice <Money paise={cmp.invoiceTaxPaise} />
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
        {exceeds ? (
          <div className="p-3 border-t border-neutral-200">
            <div className="text-13 text-danger mb-2">This invoice bills more than is left on the order{cmp.exceedsQuantity ? ' (quantity)' : ''}{cmp.exceedsValue ? ' (value)' : ''}. Correct the lines, or give the reason to bill more (kept in the audit history).</div>
            <input value={override} onChange={(e) => setOverride(e.target.value)} className={inputCls} placeholder="Reason, e.g. supplier sent 2 extra units, accepted" />
          </div>
        ) : null}
      </Panel>

      {err ? <div className="mb-3" role="alert"><ErrorNote message={err} /></div> : null}
      <div className="flex justify-end gap-2 mb-6">
        <Button variant="primary" size="sm" onClick={() => void submit()} disabled={post.isPending}>{post.isPending ? 'Posting…' : `Confirm and post ${isPurchase ? 'purchase' : 'sales'} invoice`}</Button>
      </div>
    </>
  );
}

function Field({ label, required, children }: { label: string; required?: boolean; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="block text-12 font-medium text-neutral-700 mb-1">{label}{required ? <span className="text-danger"> *</span> : null}</span>
      {children}
    </label>
  );
}
