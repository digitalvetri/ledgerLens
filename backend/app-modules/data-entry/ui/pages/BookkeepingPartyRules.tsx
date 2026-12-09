import { useState, type FormEvent } from 'react';
import { useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { Button } from '../components/Button';
import { useToast } from '../components/Toast';
import { confirmAction } from '../components/ConfirmDialog';
import { LedgerPicker } from '../components/LedgerPicker';
import { Modal } from '../components/Modal';
import { bookkeepingAccountingApi, bookkeepingApi } from '../lib/bookkeeping';
import type { ApiError } from '../lib/api';
import { ErrorNote, Loading, Panel, ReportHeader } from '../ui';

/**
 * /companies/:companyId/masters/party-rules — LedgerLens addition.
 *
 * "When the name contains TNEB, use the Electricity ledger." A rule picks the ledger for a payee; Debit / Credit
 * then follows the voucher type (receipt: bank Dr, ledger Cr · payment: ledger Dr, bank Cr · bill: expense or
 * Purchases Dr, seller Cr). Rules apply to vouchers made from screenshots, bills and messages, and to bank
 * statement lines in Banking. Only the rules added here are used — nothing is learned from past vouchers.
 * Stored as the company's categorize rules; plain text is saved escaped so it matches literally.
 */
type Direction = 'auto' | 'receipt' | 'payment';
type Rule = Awaited<ReturnType<typeof bookkeepingAccountingApi.listCategorizeRules>>['items'][number];

const DIRECTION_LABEL: Record<Direction, string> = { auto: 'Money in or out', receipt: 'Money in', payment: 'Money out' };
const escapeText = (t: string) => t.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const plainText = (p: string) => p.replace(/\\(.)/g, '$1');

const field = 'h-9 w-full px-2 text-13 border border-neutral-300 rounded bg-white focus:outline-none focus:border-gold';

export function BookkeepingPartyRules() {
  const { companyId = '' } = useParams();
  const qc = useQueryClient();
  const toast = useToast();
  const empty = { text: '', direction: 'payment' as Direction, ledgerId: '', note: '' };
  const [form, setForm] = useState(empty);
  const [editing, setEditing] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [newLedger, setNewLedger] = useState<{ name: string; groupId: string } | null>(null);

  const rulesQ = useQuery({ queryKey: ['de.party-rules', companyId], queryFn: () => bookkeepingAccountingApi.listCategorizeRules(companyId) });
  const ledgersQ = useQuery({ queryKey: ['tally.ledgers', companyId, ''], queryFn: () => bookkeepingApi.listLedgers(companyId) });
  const groupsQ = useQuery({ queryKey: ['tally.groups', companyId], queryFn: () => bookkeepingApi.listGroups(companyId) });
  const refresh = () => qc.invalidateQueries({ queryKey: ['de.party-rules', companyId] });
  const fail = (e: ApiError) => toast.push('error', e.message);

  const save = useMutation({
    mutationFn: () => {
      const body = { match_pattern: escapeText(form.text), counter_ledger_id: form.ledgerId, direction: form.direction, label: form.note.trim() || null };
      return editing ? bookkeepingAccountingApi.updateCategorizeRule(companyId, editing, body) : bookkeepingAccountingApi.createCategorizeRule(companyId, body);
    },
    onSuccess: async () => {
      toast.push('success', editing ? 'Rule saved.' : `Rule added — "${form.text.trim()}" now fills in its ledger.`);
      setForm(empty);
      setEditing(null);
      await refresh();
    },
    onError: (e: ApiError) => setErr(e.message),
  });
  // "+ New ledger" in the picker: made here and selected for the rule, without leaving the page.
  const makeLedger = useMutation({
    mutationFn: (v: { name: string; groupId: string }) => bookkeepingApi.createLedger(companyId, { name: v.name.trim(), group_id: v.groupId }),
    onSuccess: async (l) => {
      await qc.invalidateQueries({ queryKey: ['tally.ledgers', companyId] });
      setForm((f) => ({ ...f, ledgerId: l.id }));
      setNewLedger(null);
      toast.push('success', `Ledger "${l.name}" created and picked.`);
    },
    onError: fail,
  });
  function startNewLedger(typed: string) {
    const groups = groupsQ.data?.items ?? [];
    // A sensible first guess for the group: money out → an expense, money in → a customer. Changeable.
    const guess = form.direction === 'receipt' ? 'Sundry Debtors' : form.direction === 'payment' ? 'Indirect Expenses' : '';
    setNewLedger({ name: typed || form.text.trim(), groupId: groups.find((g) => g.name === guess)?.id ?? '' });
  }

  const toggle = useMutation({
    mutationFn: (r: Rule) => bookkeepingAccountingApi.updateCategorizeRule(companyId, r.id, { enabled: !r.enabled }),
    onSuccess: refresh,
    onError: fail,
  });
  const remove = useMutation({
    mutationFn: (id: string) => bookkeepingAccountingApi.deleteCategorizeRule(companyId, id),
    onSuccess: () => { toast.push('success', 'Rule removed.'); return refresh(); },
    onError: fail,
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    if (!form.text.trim()) return setErr('Type the name (or part of it) to look for, e.g. TNEB.');
    if (!form.ledgerId) return setErr('Pick the ledger to use.');
    save.mutate();
  }
  function edit(r: Rule) {
    setEditing(r.id);
    setErr(null);
    setForm({ text: plainText(r.match_pattern), direction: r.direction, ledgerId: r.counter_ledger_id, note: r.label ?? '' });
  }

  if (rulesQ.isLoading || ledgersQ.isLoading || groupsQ.isLoading) return <Loading />;
  if (rulesQ.isError) return <ErrorNote message={(rulesQ.error as Error).message} />;
  const rules = (rulesQ.data?.items ?? []).filter((r) => r.source === 'user');
  const ledgers = (ledgersQ.data?.items ?? []).slice().sort((a, b) => a.name.localeCompare(b.name));

  return (
    <div data-testid="de-party-rules">
      <ReportHeader
        title="Party rules"
        subtitle="Tell the books which ledger to use for a payee. When a screenshot, bill or bank line has a name that contains your text, its voucher uses your ledger — Debit and Credit follow the voucher type."
      />

      <Panel title={editing ? 'Edit rule' : 'Add a rule'} className="mb-4">
        <form onSubmit={submit} className="p-3 grid gap-3 md:grid-cols-[1.3fr_1fr_1.3fr_1fr_auto] md:items-end">
          <label className="block">
            <span className="block text-11 text-neutral-500 mb-1">When the name contains</span>
            <input className={field} value={form.text} onChange={(e) => setForm({ ...form, text: e.target.value })} placeholder="e.g. TNEB" autoFocus data-testid="rule-text" />
          </label>
          <label className="block">
            <span className="block text-11 text-neutral-500 mb-1">Money</span>
            <select className={field} value={form.direction} onChange={(e) => setForm({ ...form, direction: e.target.value as Direction })}>
              <option value="payment">Money out (we pay)</option>
              <option value="receipt">Money in (we receive)</option>
              <option value="auto">Either</option>
            </select>
          </label>
          <div className="block">
            <span className="block text-11 text-neutral-500 mb-1">Use ledger</span>
            <LedgerPicker ledgers={ledgers} groups={groupsQ.data?.items ?? []} value={form.ledgerId} onChange={(id) => setForm({ ...form, ledgerId: id })} onCreate={startNewLedger} placeholder="Search, e.g. Electricity" testId="rule-ledger" />
          </div>
          <label className="block">
            <span className="block text-11 text-neutral-500 mb-1">Note (optional)</span>
            <input className={field} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} placeholder="e.g. EB bill" />
          </label>
          <div className="flex gap-2">
            {editing ? <Button type="button" size="sm" onClick={() => { setEditing(null); setForm(empty); setErr(null); }}>Cancel</Button> : null}
            <Button type="submit" variant="primary" size="sm" disabled={save.isPending} data-testid="rule-save">
              {editing ? 'Save' : <><Plus size={14} strokeWidth={1.75} className="mr-1" /> Add rule</>}
            </Button>
          </div>
          {err ? <p className="md:col-span-5 text-12 text-danger">{err}</p> : null}
          {form.ledgerId ? (
            <p className="md:col-span-5 text-12 text-neutral-500">
              Fills in: <Entry direction={form.direction} ledger={ledgers.find((l) => l.id === form.ledgerId)?.name ?? ''} />
            </p>
          ) : null}
        </form>
      </Panel>

      <Modal
        open={!!newLedger}
        title="New ledger"
        onClose={() => setNewLedger(null)}
        width="w-[440px]"
        footer={<>
          <Button type="button" size="sm" onClick={() => setNewLedger(null)}>Cancel</Button>
          <Button
            type="button"
            variant="primary"
            size="sm"
            disabled={!newLedger?.name.trim() || !newLedger?.groupId || makeLedger.isPending}
            onClick={() => newLedger && makeLedger.mutate(newLedger)}
            data-testid="new-ledger-create"
          >
            Create and pick
          </Button>
        </>}
      >
        {newLedger ? (
          <div className="space-y-3">
            <label className="block">
              <span className="block text-11 text-neutral-500 mb-1">Ledger name</span>
              <input className={field} value={newLedger.name} onChange={(e) => setNewLedger({ ...newLedger, name: e.target.value })} placeholder="e.g. Internet & Phone" data-testid="new-ledger-name" />
            </label>
            <label className="block">
              <span className="block text-11 text-neutral-500 mb-1">Under group</span>
              <select className={field} value={newLedger.groupId} onChange={(e) => setNewLedger({ ...newLedger, groupId: e.target.value })} data-testid="new-ledger-group">
                <option value="">Select group…</option>
                {(groupsQ.data?.items ?? []).slice().sort((a, b) => a.name.localeCompare(b.name)).map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
              </select>
            </label>
            <p className="text-11 text-neutral-500">Suppliers go under Sundry Creditors, customers under Sundry Debtors, costs like phone or transport under Indirect Expenses. Opening balance and GST details can be added later in Ledgers.</p>
          </div>
        ) : null}
      </Modal>

      {rules.length === 0 ? (
        <div className="bg-white border border-neutral-200 rounded p-6 text-13 text-neutral-500">
          No rules yet. Add one above — for example <b>TNEB</b> → <b>Electricity</b>, or <b>Velan</b> → <b>Velan Packaging</b>.
        </div>
      ) : (
        <div className="bg-white border border-neutral-200 rounded overflow-x-auto">
          <table className="hr-float w-full text-13 min-w-[760px]">
            <thead>
              <tr className="text-left text-11 text-neutral-500 tracking-[0.06em]">
                <th className="px-3 py-2 font-normal">NAME CONTAINS</th>
                <th className="px-3 py-2 font-normal">MONEY</th>
                <th className="px-3 py-2 font-normal">LEDGER</th>
                <th className="px-3 py-2 font-normal">FILLS IN</th>
                <th className="px-3 py-2 font-normal">ON</th>
                <th className="px-3 py-2 font-normal" />
              </tr>
            </thead>
            <tbody>
              {rules.map((r) => (
                <tr key={r.id} className={`border-t border-neutral-100 ${r.enabled ? '' : 'opacity-50'}`}>
                  <td className="px-3 py-2 text-neutral-900 font-medium">
                    {plainText(r.match_pattern)}
                    {r.label ? <span className="block text-11 font-normal text-neutral-500">{r.label}</span> : null}
                  </td>
                  <td className="px-3 py-2 text-neutral-700">{DIRECTION_LABEL[r.direction]}</td>
                  <td className="px-3 py-2 text-neutral-900">{r.counter_ledger_name}</td>
                  <td className="px-3 py-2 text-12 text-neutral-600"><Entry direction={r.direction} ledger={r.counter_ledger_name} /></td>
                  <td className="px-3 py-2">
                    <input type="checkbox" checked={r.enabled} onChange={() => toggle.mutate(r)} aria-label={`Rule ${plainText(r.match_pattern)} on`} />
                  </td>
                  <td className="px-3 py-2 text-right whitespace-nowrap">
                    <button type="button" onClick={() => edit(r)} className="p-1 text-neutral-500 hover:text-neutral-900" aria-label="Edit rule"><Pencil size={14} /></button>
                    <button
                      type="button"
                      onClick={async () => { if (await confirmAction(`Remove the rule "${plainText(r.match_pattern)}" → ${r.counter_ledger_name}?`, { action: 'Remove' })) remove.mutate(r.id); }}
                      className="p-1 text-neutral-500 hover:text-danger"
                      aria-label="Remove rule"
                    >
                      <Trash2 size={14} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** The voucher lines a rule produces, in words — so Dr/Cr is visible before it is used. */
function Entry({ direction, ledger }: { direction: Direction; ledger: string }) {
  const out = <><b className="text-neutral-800">{ledger}</b> Dr · Bank/Cash Cr</>;
  const inn = <>Bank/Cash Dr · <b className="text-neutral-800">{ledger}</b> Cr</>;
  if (direction === 'payment') return <span>{out}</span>;
  if (direction === 'receipt') return <span>{inn}</span>;
  return <span>Paid: {out} &nbsp;|&nbsp; Received: {inn}</span>;
}
