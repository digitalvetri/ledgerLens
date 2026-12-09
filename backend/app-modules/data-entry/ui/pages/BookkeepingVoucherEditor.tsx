import { useEffect, useMemo, useState } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Check, Plus, Trash2 } from 'lucide-react';
import { Button } from '../components/Button';
import { useToast } from '../components/Toast';
import {
  bookkeepingApi, bookkeepingAccountingApi, dataEntryCaptureApi,
  type BookkeepingVoucherType, type CreateVoucherInput, type CaptureItem,
} from '../lib/bookkeeping';
import { CapturePreview } from '../components/CapturePreview';
import { Money, Panel, Loading, usePeriod, ErrorNote } from '../ui';
import type { ApiError } from '../lib/api';
import { istToday } from '../lib/dates';

/**
 * Voucher entry — /vouchers/new and /vouchers/:voucherId/edit.
 *
 * The screen keeps the accountant's grammar: pick a voucher type, key the
 * debit and credit lines, watch the difference reach zero. The Dr/Cr
 * totals update as you type and the Save button stays disabled while the
 * voucher is out of balance — the same rule the server enforces, shown
 * early rather than as a rejection.
 *
 * For sales and purchase vouchers the item grid can BUILD the accounting
 * lines: taxable value to the sales/purchase ledger, tax to the GST
 * ledgers, total to the party. The generated lines stay editable.
 */

interface EntryDraft {
  key: string;
  ledgerId: string;
  entryType: 'dr' | 'cr';
  amountRupees: string;
  narration: string;
  billRef: string;
}

const uid = () => Math.random().toString(36).slice(2, 9);
const emptyEntry = (): EntryDraft => ({ key: uid(), ledgerId: '', entryType: 'dr', amountRupees: '', narration: '', billRef: '' });
const toPaise = (v: string) => Math.round((Number(String(v).replace(/[₹,\s]/g, '')) || 0) * 100);

export function BookkeepingVoucherEditor() {
  const { companyId = '', voucherId } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const { from } = usePeriod();
  const isEdit = Boolean(voucherId);
  const base = `/companies/${companyId}`;

  const typesQ = useQuery({ queryKey: ['tally.voucherTypes', companyId], queryFn: () => bookkeepingAccountingApi.listVoucherTypes(companyId) });
  const ledgersQ = useQuery({ queryKey: ['tally.ledgers', companyId, ''], queryFn: () => bookkeepingApi.listLedgers(companyId) });
  const existingQ = useQuery({
    queryKey: ['tally.voucher', companyId, voucherId],
    enabled: isEdit,
    queryFn: () => bookkeepingAccountingApi.getVoucher(companyId, voucherId!),
  });

  const [typeId, setTypeId] = useState('');
  const [date, setDate] = useState(() => params.get('date') || istToday());
  const [voucherNumber, setVoucherNumber] = useState('');
  const [reference, setReference] = useState('');
  const [narration, setNarration] = useState('');
  const [partyLedgerId, setPartyLedgerId] = useState('');
  const [placeOfSupply, setPlaceOfSupply] = useState('');
  const [entries, setEntries] = useState<EntryDraft[]>([emptyEntry(), emptyEntry()]);
  const [err, setErr] = useState<string | null>(null);

  // LedgerLens addition: /vouchers/new?capture=<id> — a voucher made from a screenshot, bill or WhatsApp message.
  // The form is filled from what was read — the payee's ledger (a Party rule's, one with the same name, or a new one
  // made from the name) and the bank with the screenshot's account number — and the person checks it and posts. Posting goes through
  // the capture endpoint, which posts the same voucher and marks the screenshot Done (both or neither).
  const captureId = isEdit ? null : params.get('capture');
  const captureQ = useQuery({
    queryKey: ['de.capture', companyId, captureId],
    enabled: Boolean(captureId),
    queryFn: () => dataEntryCaptureApi.get(companyId, captureId!),
  });
  const banksQ = useQuery({
    queryKey: ['tally.bankAccounts', companyId, 'capture'],
    enabled: Boolean(captureId),
    queryFn: () => bookkeepingAccountingApi.bankAccounts(companyId),
  });
  const [prefilled, setPrefilled] = useState(false);
  const [newLedger, setNewLedger] = useState<{ name: string; group: string } | null>(null);
  const newOption = newLedger ? <option value="new">＋ New ledger: {newLedger.name} ({newLedger.group})</option> : null;

  const types = useMemo(() => typesQ.data?.items ?? [], [typesQ.data]);
  const ledgers = ledgersQ.data?.items ?? [];
  const activeType: BookkeepingVoucherType | undefined = types.find((t) => t.id === typeId);

  // Pick a sensible default type: the one asked for in the URL, else Payment.
  useEffect(() => {
    if (typeId || !types.length) return;
    const wanted = params.get('type');
    setTypeId((wanted ? types.find((t) => t.code === wanted)?.id : undefined) ?? types.find((t) => t.code === 'payment')?.id ?? types[0].id);
  }, [types, typeId, params]);

  // Load an existing voucher into the form.
  useEffect(() => {
    const v = existingQ.data;
    if (!v) return;
    setTypeId(v.voucher_type_id);
    setDate(v.date);
    setVoucherNumber(v.voucher_number);
    setReference(v.reference_number ?? '');
    setNarration(v.narration ?? '');
    setPartyLedgerId(v.party_ledger_id ?? '');
    setPlaceOfSupply(v.place_of_supply ?? '');
    setEntries((v.entries ?? []).map((e) => ({
      key: uid(), ledgerId: e.ledger_id, entryType: e.entry_type,
      amountRupees: (e.amount_paise / 100).toFixed(2), narration: e.narration ?? '',
      billRef: e.bill_allocations[0]?.bill_ref ?? '',
    })));
  }, [existingQ.data]);

  useEffect(() => {
    const c = captureQ.data;
    if (prefilled || !c || !types.length || !ledgersQ.data || !banksQ.data) return;
    const all = ledgersQ.data.items;
    const byName = (n: string) => all.find((l) => l.name.toLowerCase() === n)?.id ?? '';
    const firstBank = banksQ.data.items[0]?.ledger_id || '';
    const money = c.prefill.cash ? (byName('cash') || firstBank) : (c.prefill.bank?.ledger_id || firstBank || byName('cash'));
    const other = c.prefill.ledger_id ?? (c.prefill.new_ledger ? 'new' : '');
    setNewLedger(c.prefill.new_ledger);
    const amount = c.amount_paise != null ? (c.amount_paise / 100).toFixed(2) : '';
    const code = c.prefill.voucher_type_code;
    const t = types.find((x) => x.code === code);
    if (t) setTypeId(t.id);
    if (c.date) setDate(c.date);
    setReference(c.prefill.reference_number ?? '');
    setNarration(c.prefill.narration);
    const line = (ledgerId: string, entryType: 'dr' | 'cr'): EntryDraft => ({ ...emptyEntry(), ledgerId, entryType, amountRupees: amount });
    if (code === 'receipt') setEntries([line(money, 'dr'), line(other, 'cr')]);
    else if (code === 'purchase') {
      // A bill: the supplier is the party; the purchase/expense line (and any GST split) is the person's to key.
      setPartyLedgerId(other);
      setEntries([line(c.prefill.expense_ledger?.id || byName('purchases'), 'dr'), line(other, 'cr')]);
    } else setEntries([line(other, 'dr'), line(money, 'cr')]);
    setPrefilled(true);
  }, [captureQ.data, types, ledgersQ.data, banksQ.data, prefilled]);

  const totals = useMemo(() => {
    const dr = entries.filter((e) => e.entryType === 'dr').reduce((s, e) => s + toPaise(e.amountRupees), 0);
    const cr = entries.filter((e) => e.entryType === 'cr').reduce((s, e) => s + toPaise(e.amountRupees), 0);
    return { dr, cr, diff: dr - cr };
  }, [entries]);

  const save = useMutation({
    mutationFn: () => {
      const payload: CreateVoucherInput = {
        voucher_type_id: typeId,
        date,
        voucher_number: voucherNumber.trim() || undefined,
        reference_number: reference.trim() || null,
        narration: narration.trim() || null,
        party_ledger_id: partyLedgerId || null,
        place_of_supply: placeOfSupply.trim() || null,
        entries: activeType?.affects_accounts
          ? entries.filter((e) => e.ledgerId && toPaise(e.amountRupees) > 0).map((e) => ({
              ledger_id: e.ledgerId,
              entry_type: e.entryType,
              amount_paise: toPaise(e.amountRupees),
              narration: e.narration.trim() || null,
              is_party_ledger: e.ledgerId === partyLedgerId,
              bill_allocations: e.billRef.trim()
                ? [{
                    bill_ref: e.billRef.trim(),
                    method: (e.ledgerId === partyLedgerId && (activeType?.code === 'sales' || activeType?.code === 'purchase') ? 'new' : 'against') as 'new' | 'against',
                    amount_paise: toPaise(e.amountRupees),
                  }]
                : undefined,
            }))
          : undefined,
        // Stock item lines belong to Inventory, which is not part of Data entry.
      };
      if (captureId) {
        const usesNew = payload.party_ledger_id === 'new' || (payload.entries ?? []).some((e) => e.ledger_id === 'new');
        return dataEntryCaptureApi.post(companyId, captureId, { ...payload, new_ledger: usesNew ? newLedger : null }).then((r) => r.voucher);
      }
      return isEdit
        ? bookkeepingAccountingApi.updateVoucher(companyId, voucherId!, payload)
        : bookkeepingAccountingApi.createVoucher(companyId, payload);
    },
    onSuccess: async (v) => {
      if (captureId) await qc.invalidateQueries({ queryKey: ['de.captures', companyId] });
      await qc.invalidateQueries({ queryKey: ['tally.vouchers', companyId] });
      await qc.invalidateQueries({ queryKey: ['tally.dashboard', companyId] });
      toast.push('success', `${v.voucher_type_name ?? 'Voucher'} ${v.voucher_number} ${isEdit ? 'updated' : 'posted'}.`);
      navigate(`${base}/vouchers/${v.id}`);
    },
    onError: (e: ApiError) => setErr(e.message),
  });

  function submit() {
    setErr(null);
    if (!typeId) { setErr('Choose a voucher type.'); return; }
    if (activeType?.affects_accounts) {
      const usable = entries.filter((e) => e.ledgerId && toPaise(e.amountRupees) > 0);
      if (usable.length < 2) { setErr('An accounting voucher needs at least one debit and one credit line.'); return; }
      if (totals.diff !== 0) { setErr('Debits must equal credits before this voucher can be saved.'); return; }
    }
    save.mutate();
  }

  if (typesQ.isLoading || ledgersQ.isLoading || (isEdit && existingQ.isLoading) || (captureId && (captureQ.isLoading || banksQ.isLoading))) return <Loading />;
  if (captureId && captureQ.isError) return <ErrorNote message={(captureQ.error as Error).message} />;
  if (captureQ.data?.state === 'done' && captureQ.data.voucher) {
    return <ErrorNote message={`This was already entered as voucher ${captureQ.data.voucher.number}.`} />;
  }
  if (captureQ.data?.state === 'in_review') {
    return <ErrorNote message="This screenshot is not approved in Review yet. Approve it in Review first — a voucher is made only from a checked screenshot." />;
  }

  const showItems = Boolean(activeType?.affects_stock);
  const showParty = ['sales', 'purchase', 'receipt', 'payment', 'debit_note', 'credit_note', 'sales_order', 'purchase_order', 'delivery_note', 'receipt_note', 'quotation'].includes(activeType?.code ?? '');

  return (
    <div data-testid="tally-voucher-editor" className={captureQ.data ? 'xl:grid xl:grid-cols-[minmax(0,1fr)_340px] xl:gap-4' : undefined}>
     <div>
      <header className="flex items-start justify-between gap-4 mb-4 flex-wrap">
        <div>
          <h2 className="text-16 font-semibold text-neutral-900">{isEdit ? 'Alter voucher' : captureId ? 'New voucher from screenshot' : 'New voucher'}</h2>
          <p className="text-12 text-neutral-500 mt-0.5">
            {isEdit
              ? 'Altering a posted voucher is recorded in the audit trail with a before-and-after snapshot.'
              : 'The voucher is validated and posted server-side; the balances update the moment it saves.'}
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="secondary" size="sm" onClick={() => navigate(-1)}>Cancel</Button>
          <Button variant="primary" size="sm" onClick={submit} disabled={save.isPending || (Boolean(activeType?.affects_accounts) && totals.diff !== 0)}>
            {save.isPending ? 'Saving…' : isEdit ? 'Save changes' : 'Post voucher'}
          </Button>
        </div>
      </header>

      {err ? <div className="mb-3"><ErrorNote message={err} /></div> : null}

      <Panel className="mb-3">
        <div className="p-3 grid grid-cols-1 md:grid-cols-4 gap-3">
          <Field label="Voucher type" required>
            <select value={typeId} onChange={(e) => setTypeId(e.target.value)} className={inputCls} disabled={isEdit}>
              {types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </Field>
          <Field label="Date" required>
            <input type="date" value={date} min={from || undefined} onChange={(e) => setDate(e.target.value)} className={inputCls} />
          </Field>
          <Field label={`Voucher no.${activeType?.numbering_method === 'auto' ? ' (auto)' : ''}`}>
            <input
              value={voucherNumber} onChange={(e) => setVoucherNumber(e.target.value)}
              placeholder={activeType?.numbering_method === 'auto' ? `${activeType.prefix ?? ''}${String(activeType.current_number + 1).padStart(4, '0')}` : 'Required'}
              className={inputCls}
            />
          </Field>
          <Field label="Reference">
            <input value={reference} onChange={(e) => setReference(e.target.value)} className={inputCls} />
          </Field>
          {showParty ? (
            <Field label="Party">
              <select value={partyLedgerId} onChange={(e) => setPartyLedgerId(e.target.value)} className={inputCls}>
                <option value="">None</option>
                {newOption}
                {ledgers.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </select>
            </Field>
          ) : null}
          {showItems ? (
            <Field label="Place of supply (state code)">
              <input value={placeOfSupply} onChange={(e) => setPlaceOfSupply(e.target.value)} placeholder="e.g. 33" className={inputCls} maxLength={2} />
            </Field>
          ) : null}
        </div>
      </Panel>

      {/* Stock item lines belong to Inventory, which is not part of Data entry. */}

      {captureQ.data && activeType?.affects_accounts ? (
        <FilledFrom
          prefill={captureQ.data.prefill}
          counterparty={captureQ.data.counterparty}
          usesNew={partyLedgerId === 'new' || entries.some((e) => e.ledgerId === 'new')}
          bankName={(id) => ledgers.find((l) => l.id === id)?.name ?? null}
          moneyLedgerIds={entries.map((e) => e.ledgerId)}
          firstBankId={banksQ.data?.items[0]?.ledger_id ?? null}
        />
      ) : null}

      {activeType?.affects_accounts ? (
        <Panel
          title="Accounting entries"
          actions={
            <button type="button" onClick={() => setEntries((s) => [...s, emptyEntry()])} className="text-12 text-gold hover:underline inline-flex items-center gap-1">
              <Plus size={12} /> Add line
            </button>
          }
        >
          <div className="overflow-x-auto">
            <table className="w-full text-13" style={{ minWidth: '720px' }}>
              <thead>
                <tr className="text-left text-11 text-neutral-500 border-b border-neutral-100">
                  <th className="px-3 py-2 font-normal">LEDGER</th>
                  <th className="px-3 py-2 font-normal w-[90px]">DR / CR</th>
                  <th className="px-3 py-2 font-normal text-right w-[140px]">AMOUNT (₹)</th>
                  <th className="px-3 py-2 font-normal">BILL REF</th>
                  <th className="px-3 py-2 font-normal">LINE NARRATION</th>
                  <th className="w-8" />
                </tr>
              </thead>
              <tbody>
                {entries.map((e, idx) => (
                  <tr key={e.key} className="border-t border-neutral-100">
                    <td className="px-3 py-1.5">
                      <select value={e.ledgerId} onChange={(ev) => setEntries((s) => s.map((x, n) => (n === idx ? { ...x, ledgerId: ev.target.value } : x)))} className={cellCls} data-testid={`entry-ledger-${idx}`}>
                        <option value="">Select ledger…</option>
                        {newOption}
                        {ledgers.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                      </select>
                    </td>
                    <td className="px-3 py-1.5">
                      <select value={e.entryType} onChange={(ev) => setEntries((s) => s.map((x, n) => (n === idx ? { ...x, entryType: ev.target.value as 'dr' | 'cr' } : x)))} className={`${cellCls} uppercase`}>
                        <option value="dr">Dr</option>
                        <option value="cr">Cr</option>
                      </select>
                    </td>
                    <td className="px-3 py-1.5">
                      <input
                        value={e.amountRupees}
                        onChange={(ev) => setEntries((s) => s.map((x, n) => (n === idx ? { ...x, amountRupees: ev.target.value } : x)))}
                        className={`${cellCls} text-right font-mono`} placeholder="0.00"
                        data-testid={`entry-amount-${idx}`}
                      />
                    </td>
                    <td className="px-3 py-1.5">
                      <input value={e.billRef} onChange={(ev) => setEntries((s) => s.map((x, n) => (n === idx ? { ...x, billRef: ev.target.value } : x)))} className={cellCls} placeholder="optional" />
                    </td>
                    <td className="px-3 py-1.5">
                      <input value={e.narration} onChange={(ev) => setEntries((s) => s.map((x, n) => (n === idx ? { ...x, narration: ev.target.value } : x)))} className={cellCls} />
                    </td>
                    <td className="px-2">
                      <button type="button" onClick={() => setEntries((s) => s.filter((_, n) => n !== idx))} className="text-neutral-400 hover:text-danger" aria-label="Remove line">
                        <Trash2 size={13} strokeWidth={1.75} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="border-t-2 border-neutral-200">
                <tr>
                  <td className="px-3 py-2 text-12 text-neutral-500" colSpan={2}>Totals</td>
                  <td className="px-3 py-2 text-right">
                    <div className="text-12 text-neutral-500">Dr <Money paise={totals.dr} /></div>
                    <div className="text-12 text-neutral-500">Cr <Money paise={totals.cr} /></div>
                  </td>
                  <td className="px-3 py-2" colSpan={3}>
                    {totals.diff === 0 ? (
                      <span className="text-12 text-emerald-700">Balanced</span>
                    ) : (
                      <span className="text-12 text-danger" data-testid="voucher-difference">
                        Out of balance by ₹{(Math.abs(totals.diff) / 100).toFixed(2)} ({totals.diff > 0 ? 'excess debit' : 'excess credit'})
                      </span>
                    )}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        </Panel>
      ) : null}

      <div className="mt-3">
        <Panel title="Narration">
          <div className="p-3">
            <textarea value={narration} onChange={(e) => setNarration(e.target.value)} rows={2} className="w-full px-2 py-1 text-13 border border-neutral-300 rounded focus:outline-none focus:border-gold" placeholder="What this voucher is for." />
          </div>
        </Panel>
      </div>
     </div>
      {captureQ.data ? (
        <aside className="mt-3 xl:mt-0">
          <CapturePreview item={captureQ.data} base={base} />
        </aside>
      ) : null}
    </div>
  );
}

const inputCls = 'h-9 w-full px-2 text-13 border border-neutral-300 rounded bg-white focus:outline-none focus:border-gold';
const cellCls = 'h-8 w-full px-1.5 text-13 border border-neutral-200 rounded bg-white focus:outline-none focus:border-gold';

function Field({ label, required, children }: { label: string; required?: boolean; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="block text-12 font-medium text-neutral-700 mb-1">{label}{required ? <span className="text-danger"> *</span> : null}</span>
      {children}
    </label>
  );
}

/** What the screenshot filled in by itself, and what to check — shown above the lines of a voucher made from it. */
function FilledFrom({ prefill, counterparty, usesNew, bankName, moneyLedgerIds, firstBankId }: {
  prefill: CaptureItem['prefill'];
  counterparty: string | null;
  usesNew: boolean;
  bankName: (id: string) => string | null;
  moneyLedgerIds: string[];
  firstBankId: string | null;
}) {
  const ok: string[] = [];
  const check: string[] = [];
  const ruleText = prefill.rule ? `your Party rule "${prefill.rule.label || ruleWords(prefill.rule.pattern)}"` : '';
  if (prefill.ledger_id && prefill.ledger_source === 'rule') ok.push(`${prefill.ledger_name}: ${ruleText} matched ${counterparty ?? 'this name'}.`);
  else if (prefill.ledger_id && prefill.ledger_source === 'same_name') ok.push(`${prefill.ledger_name}: the ledger with the same name.`);
  else if (prefill.new_ledger && usesNew) ok.push(`${prefill.new_ledger.name} is not a ledger yet — posting creates it under ${prefill.new_ledger.group}. Pick another ledger in the line to change this.`);
  else if (!prefill.ledger_id && !prefill.new_ledger) check.push('The name on the screenshot could not be read — pick the ledger.');
  if (prefill.expense_ledger) ok.push(`${prefill.expense_ledger.name} instead of Purchases: ${ruleText} matched ${counterparty ?? 'this bill'}.`);
  const b = prefill.bank;
  const acct = b ? [b.name, b.last4 ? `••${b.last4}` : null].filter(Boolean).join(' ') : '';
  if (b?.ledger_id) ok.push(`${b.ledger_name}: its account number ends in ${b.last4}, the same as on the screenshot (${acct}).`);
  else if (b && !prefill.cash) {
    const used = firstBankId && moneyLedgerIds.includes(firstBankId) ? bankName(firstBankId) : null;
    check.push(`The screenshot says the money moved through ${acct}, but no bank ledger here has an account number ending in ${b.last4 ?? 'those digits'}${used ? ` — ${used} was put in instead. Check it` : ''}. Add the account number to the right bank ledger and it will be picked next time.`);
  }
  if (!ok.length && !check.length) return null;
  return (
    <div className="mb-3 space-y-1" data-testid="capture-filled">
      {ok.map((t) => (
        <div key={t} className="flex items-start gap-1.5 text-12 text-emerald-700 bg-emerald-50 rounded px-2 py-1"><Check size={13} className="mt-0.5 flex-shrink-0" /><span>{t}</span></div>
      ))}
      {check.map((t) => (
        <div key={t} className="flex items-start gap-1.5 text-12 text-amber-800 bg-amber-50 rounded px-2 py-1"><AlertTriangle size={13} className="mt-0.5 flex-shrink-0" /><span>{t}</span></div>
      ))}
    </div>
  );
}

/** A rule's text as typed: plain words are stored escaped (so "A.K. Stores" matches literally). */
function ruleWords(pattern: string): string {
  return pattern.replace(/\\(.)/g, '$1');
}
