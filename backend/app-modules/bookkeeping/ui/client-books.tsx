'use client';
import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ChevronLeft, Plus } from 'lucide-react';
import { Button, TabPanel, Tabs } from '@ledgerlens/ui';
import type { PeriodPreset } from '@ledgerlens/core/periods';
import { PeriodPicker } from '../../shared/ui/period-picker';
import { AccountBook } from './account-book';
import { AddEntryDialog } from './add-entry';
import { DayBook, type EntryEdit } from './day-book';
import { BooksSummary } from './summary';
import type { BookEntry, ClientBooks } from '@ledgerlens/core/books-model';

export type BooksTab = 'entries' | 'bank' | 'cash' | 'summary' | 'statements' | 'compare' | 'report';
/** Tabs whose content is rendered on the server (statements list, tally, report) — switching to them navigates. */
export const SERVER_TABS: BooksTab[] = ['statements', 'compare', 'report'];
const TABS: { value: BooksTab; label: string }[] = [
  { value: 'bank', label: 'Bank Book' },
  { value: 'cash', label: 'Cash Book' },
  { value: 'summary', label: 'Summary' },
  { value: 'statements', label: 'Statements' },
  { value: 'compare', label: 'Compare with bank' },
  { value: 'report', label: 'Create report' },
  { value: 'entries', label: 'Entries (edit)' },
];

/**
 * Bookkeeping for one company: Bank Book · Cash Book · Summary · Statements · Compare with bank · Create report ·
 * Entries (inline edit). One gold action: Add entry. `server` holds the server-rendered panels for the active
 * server tab (statements / compare / report).
 */
export function ClientBooksView({ data, tab: initialTab, account: initialAccount, period, canEdit, canSetOpening = false, server }: { data: ClientBooks; tab: BooksTab; account: string; period: { from: string; to: string; preset: PeriodPreset; label: string }; canEdit: boolean; canSetOpening?: boolean; server?: React.ReactNode }) {
  const router = useRouter();
  const [tab, setTab] = React.useState<BooksTab>(initialTab);
  const [account, setAccount] = React.useState(initialAccount);
  const [adding, setAdding] = React.useState(false);
  const [addMode, setAddMode] = React.useState<'out' | 'transfer' | undefined>(undefined);
  const [edits, setEdits] = React.useState<Record<string, EntryEdit>>({});
  const [seen, setSeen] = React.useState(data.entries);
  if (seen !== data.entries) {
    // Fresh server data already holds the saved edits.
    setSeen(data.entries);
    setEdits({});
  }

  // Keep tab/account in the URL (shareable) without a server round trip.
  const sync = (t: BooksTab, a: string) => {
    const u = new URL(window.location.href);
    u.searchParams.set('tab', t);
    if (t === 'bank' && a !== 'all') u.searchParams.set('account', a);
    else u.searchParams.delete('account');
    window.history.replaceState(null, '', u.toString());
  };
  const go = (t: BooksTab, a = account) => {
    if (SERVER_TABS.includes(t) || SERVER_TABS.includes(tab)) {
      // Server panels need fresh data; keep the period.
      router.push(`/books/${data.client.id}?from=${period.from}&to=${period.to}&tab=${t}`);
      setTab(t);
      return;
    }
    setTab(t);
    setAccount(a);
    sync(t, a);
  };

  const kindOf = React.useMemo(() => new Map(data.accounts.map((a) => [a.id, a.kind])), [data.accounts]);
  const cashId = data.accounts.find((a) => a.kind === 'cash')?.id ?? null;
  // Saved inline edits show at once; the refreshed server data replaces them.
  const entries = React.useMemo<BookEntry[]>(
    () =>
      data.entries.map((e) => {
        const ed = edits[e.id];
        if (!ed) return e;
        // Same rule as the server: Paid via decides cash; an unchanged Paid via keeps the entry where it was.
        const isCash = ed.accountId === e.accountId ? e.isCash : ed.accountId ? kindOf.get(ed.accountId) === 'cash' : false;
        return {
          ...e,
          ...ed,
          bookAccountId: ed.accountId ?? (isCash ? cashId : null),
          isCash,
          tally: isCash ? 'cash' : e.tally === 'cash' ? 'unchecked' : e.tally,
        };
      }),
    [data.entries, edits, kindOf, cashId],
  );

  const defaultAccount = tab === 'cash' ? cashId : tab === 'bank' && account !== 'all' ? account : null;

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-3 pb-4">
        <div className="min-w-0">
          <Link href={`/books?from=${period.from}&to=${period.to}`} className="-ml-1 inline-flex min-h-11 items-center gap-1 text-[13px] text-text-3 hover:text-text sm:min-h-0">
            <ChevronLeft size={14} /> Bookkeeping
          </Link>
          <h1 className="truncate text-[28px] font-semibold leading-[1.2] tracking-tight">{data.client.name}</h1>
        </div>
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          <PeriodPicker from={period.from} to={period.to} preset={period.preset} label={period.label} />
          {canEdit ? (
            <Button variant="accent" onClick={() => { setAddMode(undefined); setAdding(true); }} className="max-sm:w-full">
              <Plus size={16} /> Add entry
            </Button>
          ) : null}
        </div>
      </div>

      <Tabs value={tab} onValueChange={(v) => go(v as BooksTab)} tabs={TABS}>
        <TabPanel value="entries" className="pt-4">
          <p className="mb-3 text-[13px] text-text-3">Fix the party, paid via or note of any entry. Changes are saved with history. For the read-only day view, open the <Link className="underline" href={`/ledger/${data.client.id}?from=${period.from}&to=${period.to}`}>Ledger</Link>.</p>
          <DayBook entries={entries} accounts={data.accounts} groups={data.groups} canEdit={canEdit} clientId={data.client.id} onEdited={(id, e) => setEdits((m) => ({ ...m, [id]: e }))} />
        </TabPanel>
        {SERVER_TABS.map((t) => (
          <TabPanel key={t} value={t} className="pt-4">
            {t === tab ? server : null}
          </TabPanel>
        ))}
        <TabPanel value="bank" className="pt-4">
          <AccountBook kind="bank" entries={entries} accounts={data.accounts} period={period} canEdit={canEdit} canSetOpening={canSetOpening} accountId={account} onAccountChange={(a) => go('bank', a)} onShowDayBook={() => go('entries')} />
        </TabPanel>
        <TabPanel value="cash" className="pt-4">
          <AccountBook kind="cash" entries={entries} accounts={data.accounts} period={period} canEdit={canEdit} canSetOpening={canSetOpening} accountId="all" onAccountChange={() => undefined} onShowDayBook={() => go('entries')} onAddTransfer={() => { setAddMode('transfer'); setAdding(true); }} />
        </TabPanel>
        <TabPanel value="summary" className="pt-4">
          <BooksSummary
            entries={entries}
            accounts={data.accounts}
            period={period}
            onOpenAccount={(id) => {
              if (!id) go('entries');
              else if (kindOf.get(id) === 'cash') go('cash');
              else go('bank', id);
            }}
          />
        </TabPanel>
      </Tabs>

      {canEdit ? <AddEntryDialog open={adding} onOpenChange={setAdding} clientId={data.client.id} accounts={data.accounts} defaultAccountId={defaultAccount} initialMode={addMode} /> : null}
    </>
  );
}
