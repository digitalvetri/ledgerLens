'use client';
import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Check, Pencil, Search, X } from 'lucide-react';
import { Amount, Button, Card, EmptyState, Field, Input, Select, Sheet, useToast } from '@ledgerlens/ui';
import { api } from '../../shared/ui/fetch';
import { inr, istDate } from '../../shared/ui/format';
import { EntryAmount, EntryProofButton, TallyBadge, VirtualRows } from './parts';
import { PartyNameList, usePartyNames } from './party-names';
import { totals, type BookAccount, type BookEntry } from '@ledgerlens/core/books-model';

export interface EntryEdit {
  partyName: string | null;
  narration: string | null;
  accountId: string | null;
}

const TEMPLATE = '100px minmax(110px,1fr) minmax(120px,1.4fr) 112px 112px minmax(120px,160px) 64px 116px 44px';
const ROW_H = 52;
const nf = new Intl.NumberFormat('en-IN');

export function matchesSearch(e: BookEntry, needle: string, accountLabel: (id: string | null) => string) {
  if (!needle) return true;
  const n = needle.toLowerCase();
  const digits = n.replace(/[₹,\s]/g, '');
  return (
    (e.partyName ?? '').toLowerCase().includes(n) ||
    (e.narration ?? '').toLowerCase().includes(n) ||
    accountLabel(e.accountId).toLowerCase().includes(n) ||
    e.shortId.toLowerCase().includes(n) ||
    (!!e.utr && /^\d{3,}$/.test(digits) && e.utr.includes(digits)) ||
    (/^\d+(\.\d{1,2})?$/.test(digits) && String(e.amountPaise / 100).startsWith(digits))
  );
}

/** Day Book: every entry in date order with inline edit of party, paid via and narration. */
export function DayBook({ entries, accounts, groups, canEdit, onEdited, clientId }: { entries: BookEntry[]; accounts: BookAccount[]; groups: { id: string; name: string }[]; canEdit: boolean; onEdited: (id: string, e: EntryEdit) => void; clientId?: string }) {
  const partyNames = usePartyNames(canEdit ? clientId : null);
  const router = useRouter();
  const toast = useToast();
  const [q, setQ] = React.useState('');
  const [group, setGroup] = React.useState('');
  const [editing, setEditing] = React.useState<string | null>(null);
  const [sheet, setSheet] = React.useState<BookEntry | null>(null);
  const labelOf = React.useMemo(() => {
    const m = new Map(accounts.map((a) => [a.id, a.label]));
    return (id: string | null) => (id ? (m.get(id) ?? 'Unknown account') : 'Not known yet');
  }, [accounts]);

  const shown = React.useMemo(() => {
    const needle = q.trim();
    return entries.filter((e) => (!group || e.groupId === group) && matchesSearch(e, needle, labelOf));
  }, [entries, q, group, labelOf]);
  const t = React.useMemo(() => totals(shown), [shown]);

  async function save(id: string, edit: EntryEdit, before: BookEntry) {
    const body: Partial<EntryEdit> = {};
    if ((edit.partyName ?? '') !== (before.partyName ?? '')) body.partyName = edit.partyName || null;
    if ((edit.narration ?? '') !== (before.narration ?? '')) body.narration = edit.narration || null;
    if (edit.accountId !== before.accountId) body.accountId = edit.accountId;
    if (!Object.keys(body).length) return true;
    try {
      await api(`/api/transactions/${id}`, { method: 'PATCH', json: body });
      onEdited(id, { partyName: body.partyName !== undefined ? body.partyName : before.partyName, narration: body.narration !== undefined ? body.narration : before.narration, accountId: body.accountId !== undefined ? body.accountId : before.accountId });
      toast({ text: 'Saved' });
      router.refresh();
      return true;
    } catch (e) {
      toast({ text: (e as Error).message });
      return false;
    }
  }

  const refresh = () => router.refresh();

  return (
    <div className="flex flex-col gap-3">
      <PartyNameList id="party-ledgers" names={partyNames} />
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full sm:w-72">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-3" aria-hidden />
          <Input aria-label="Search party, narration, amount, UTR" placeholder="Search party, narration, amount…" className="h-11 w-full pl-9 text-sm sm:h-10" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        {groups.length > 1 ? (
          <Select aria-label="WhatsApp group" className="h-11 w-full text-sm sm:h-10 sm:w-60" value={group} onChange={(e) => setGroup(e.target.value)}>
            <option value="">All groups</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>{g.name}</option>
            ))}
          </Select>
        ) : null}
        <div className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-text-2">
          <span><span className="num">{nf.format(shown.length)}</span> entries</span>
          <span>Money in <Amount className="text-ok" paise={t.inPaise} /></span>
          <span>Money out <Amount paise={t.outPaise} /></span>
        </div>
      </div>

      {entries.length === 0 ? (
        <Card>
          <EmptyState title="No entries in this period" body="Entries appear here when payment screenshots, bills or messages arrive in the client's WhatsApp group. Pick another period, or use Add entry for a cash payment." />
        </Card>
      ) : shown.length === 0 ? (
        <Card>
          <EmptyState title="Nothing matches" body="Clear the search or choose All groups to see every entry." />
        </Card>
      ) : (
        <>
          <Card className="hidden overflow-hidden xl:block">
            <div role="table" aria-label="Day Book" aria-rowcount={shown.length}>
              <div role="row" className="grid border-b border-line bg-surface-2 px-3" style={{ gridTemplateColumns: TEMPLATE }}>
                {['Date', 'Party', 'Narration', 'Money in', 'Money out', 'Paid via', 'Proof', 'Reconciled', ''].map((h, i) => (
                  <div role="columnheader" key={i} className={`micro px-2 py-2.5 ${h === 'Money in' || h === 'Money out' ? 'text-right' : ''}`}>{h}</div>
                ))}
              </div>
              <VirtualRows
                items={shown}
                rowHeight={ROW_H}
                keyOf={(e) => e.id}
                testId="daybook-scroll"
                className="max-h-[calc(100dvh-330px)] min-h-[320px]"
                render={(e) =>
                  editing === e.id ? (
                    <EditRow entry={e} accounts={accounts} onCancel={() => setEditing(null)} onSave={async (v) => (await save(e.id, v, e)) && setEditing(null)} />
                  ) : (
                    <div role="row" className="grid h-full items-center border-b border-line px-3 text-sm hover:bg-surface-2" style={{ gridTemplateColumns: TEMPLATE }} onDoubleClick={() => canEdit && setEditing(e.id)}>
                      <div role="cell" className="num truncate px-2 text-[13px]">{istDate(e.txnAt)}</div>
                      <div role="cell" className="truncate px-2" title={e.partyName ?? undefined}>{e.partyName ?? <span className="text-text-3">—</span>}</div>
                      <div role="cell" className="truncate px-2 text-text-2" title={e.narration ?? undefined}>{e.narration ?? <span className="text-text-3">—</span>}</div>
                      <div role="cell" className="px-2"><EntryAmount entry={e} side="in" /></div>
                      <div role="cell" className="px-2"><EntryAmount entry={e} side="out" /></div>
                      <div role="cell" className={`truncate px-2 text-[13px] ${e.accountId || e.isCash ? '' : 'text-warn'}`}>{e.accountId ? labelOf(e.accountId) : e.isCash ? 'Cash' : 'Not known yet'}</div>
                      <div role="cell" className="px-2"><EntryProofButton entry={e} canEdit={canEdit} onChanged={refresh} /></div>
                      <div role="cell" className="px-2"><TallyBadge chip={e.tally} /></div>
                      <div role="cell" className="px-1">
                        {canEdit ? (
                          <Button size="sm" variant="ghost" aria-label={`Edit entry ${e.shortId}`} onClick={() => setEditing(e.id)} className="size-9 px-0"><Pencil size={14} /></Button>
                        ) : null}
                      </div>
                    </div>
                  )
                }
              />
            </div>
          </Card>

          <div className="xl:hidden">
            <VirtualRows
              items={shown}
              rowHeight={112}
              keyOf={(e) => e.id}
              className="h-[calc(100dvh-330px)] min-h-[340px] rounded-[var(--radius)] border border-line bg-surface"
              render={(e) => (
                <div className="flex h-full flex-col justify-center gap-1 border-b border-line px-4">
                  <button type="button" className="flex min-h-11 flex-col gap-1 text-left" onClick={() => setSheet(e)} aria-label={`Open entry ${e.shortId}`}>
                    <div className="flex w-full items-baseline justify-between gap-2">
                      <span className="truncate font-medium">{e.partyName ?? 'No party yet'}</span>
                      <span className={`num shrink-0 text-[16px] font-semibold ${e.direction === 'in' ? 'text-ok' : ''}`}>{e.direction === 'in' ? '+' : '−'}{inr(e.amountPaise)}</span>
                    </div>
                    <span className="truncate text-[13px] text-text-2">{e.narration ?? '—'}</span>
                  </button>
                  <div className="flex items-center justify-between gap-2 text-[12px] text-text-3">
                    <span className="num truncate">{istDate(e.txnAt)} · {e.accountId ? labelOf(e.accountId) : e.isCash ? 'Cash' : 'Not known yet'}</span>
                    <span className="flex shrink-0 items-center gap-1"><EntryProofButton entry={e} canEdit={canEdit} onChanged={refresh} /><TallyBadge chip={e.tally} /></span>
                  </div>
                </div>
              )}
            />
          </div>
        </>
      )}

      <Sheet open={!!sheet} onOpenChange={(o) => !o && setSheet(null)} title={sheet ? `${sheet.direction === 'in' ? 'Money in' : 'Money out'} · ${inr(sheet.amountPaise)}` : 'Entry'}>
        {sheet ? <EntrySheet entry={sheet} accounts={accounts} canEdit={canEdit} onSave={async (v) => (await save(sheet.id, v, sheet)) && setSheet(null)} /> : null}
      </Sheet>
    </div>
  );
}

function AccountOptions({ accounts }: { accounts: BookAccount[] }) {
  return (
    <>
      <option value="">Not known yet</option>
      {accounts.map((a) => (
        <option key={a.id} value={a.id}>{a.label}{a.archived ? ' (closed)' : ''}</option>
      ))}
    </>
  );
}

function EditRow({ entry, accounts, onSave, onCancel }: { entry: BookEntry; accounts: BookAccount[]; onSave: (v: EntryEdit) => Promise<unknown>; onCancel: () => void }) {
  const [party, setParty] = React.useState(entry.partyName ?? '');
  const [narration, setNarration] = React.useState(entry.narration ?? '');
  const [account, setAccount] = React.useState(entry.accountId ?? '');
  const [busy, setBusy] = React.useState(false);
  const submit = async () => {
    setBusy(true);
    await onSave({ partyName: party.trim() || null, narration: narration.trim() || null, accountId: account || null });
    setBusy(false);
  };
  const keys = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') void submit();
    if (e.key === 'Escape') onCancel();
  };
  return (
    <div role="row" className="grid h-full items-center border-b border-line bg-gold-tint/40 px-3 text-sm" style={{ gridTemplateColumns: TEMPLATE }} onKeyDown={keys}>
      <div role="cell" className="num px-2 text-[13px]">{istDate(entry.txnAt)}</div>
      <div role="cell" className="px-1"><Input aria-label="Party" list="party-ledgers" autoComplete="off" autoFocus className="h-9 w-full text-sm" value={party} maxLength={200} onChange={(e) => setParty(e.target.value)} /></div>
      <div role="cell" className="px-1"><Input aria-label="Narration" className="h-9 w-full text-sm" value={narration} maxLength={500} onChange={(e) => setNarration(e.target.value)} /></div>
      <div role="cell" className="px-2"><EntryAmount entry={entry} side="in" /></div>
      <div role="cell" className="px-2"><EntryAmount entry={entry} side="out" /></div>
      <div role="cell" className="px-1">
        <Select aria-label="Paid via" className="h-9 w-full text-[13px]" value={account} onChange={(e) => setAccount(e.target.value)}><AccountOptions accounts={accounts} /></Select>
      </div>
      <div role="cell" className="col-span-3 flex items-center justify-end gap-1 px-1">
        <Button size="sm" variant="secondary" loading={busy} onClick={() => void submit()}><Check size={14} /> Save</Button>
        <Button size="sm" variant="ghost" aria-label="Cancel" onClick={onCancel} className="size-9 px-0"><X size={14} /></Button>
      </div>
    </div>
  );
}

function EntrySheet({ entry, accounts, canEdit, onSave }: { entry: BookEntry; accounts: BookAccount[]; canEdit: boolean; onSave: (v: EntryEdit) => Promise<unknown> }) {
  const router = useRouter();
  const [party, setParty] = React.useState(entry.partyName ?? '');
  const [narration, setNarration] = React.useState(entry.narration ?? '');
  const [account, setAccount] = React.useState(entry.accountId ?? '');
  const [busy, setBusy] = React.useState(false);
  return (
    <form
      className="flex flex-col gap-4 p-5"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        await onSave({ partyName: party.trim() || null, narration: narration.trim() || null, accountId: account || null });
        setBusy(false);
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 text-[13px] text-text-2">
        <span className="num">{istDate(entry.txnAt)}</span>
        <TallyBadge chip={entry.tally} />
      </div>
      <div className="flex items-center gap-2 text-[13px]">
        <span className="text-text-3">Proof</span>
        <EntryProofButton entry={entry} canEdit={canEdit} onChanged={() => router.refresh()} />
      </div>
      <Field label={entry.direction === 'in' ? 'Received from' : 'Paid to'} htmlFor="es-party">
        <Input id="es-party" list="party-ledgers" autoComplete="off" className="h-11" disabled={!canEdit} value={party} maxLength={200} onChange={(e) => setParty(e.target.value)} />
      </Field>
      <Field label="Paid via" htmlFor="es-account">
        <Select id="es-account" className="h-11" disabled={!canEdit} value={account} onChange={(e) => setAccount(e.target.value)}><AccountOptions accounts={accounts} /></Select>
      </Field>
      <Field label="Narration" htmlFor="es-narration">
        <Input id="es-narration" className="h-11" disabled={!canEdit} value={narration} maxLength={500} onChange={(e) => setNarration(e.target.value)} />
      </Field>
      <div className="flex flex-wrap gap-2">
        {canEdit ? <Button type="submit" variant="secondary" loading={busy} className="flex-1">Save changes</Button> : null}
        <a href={`/t/${entry.id}`} className="inline-flex h-11 flex-1 items-center justify-center rounded-[var(--radius-sm)] border border-line px-4 text-sm font-medium">Open full entry</a>
      </div>
    </form>
  );
}
