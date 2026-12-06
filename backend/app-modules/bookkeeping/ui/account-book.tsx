'use client';
import * as React from 'react';
import { useRouter } from 'next/navigation';
import { AlertTriangle, ArrowLeftRight, Info, Landmark, Pencil, Wallet } from 'lucide-react';
import { Button, Card, EmptyState, Select, Stat, cn } from '@ledgerlens/ui';
import { inr, istDate } from '../../shared/ui/format';
import { EntryAmount, EntryProofButton, TallyBadge, VirtualRows } from './parts';
import { OpeningDialog } from './opening-dialog';
import { bankNote, bookEntriesOf, firstNegative, runningBalance, totals, type BookAccount, type BookEntry } from '@ledgerlens/core/books-model';

const TEMPLATE = '100px minmax(110px,1fr) minmax(120px,1.4fr) 112px 112px 128px 64px 116px';
const ROW_H = 48;

/** Bank Book (one bank or all banks) and Cash Book: opening balance + running balance from book entries. */
export function AccountBook({
  kind,
  entries,
  accounts,
  period,
  canEdit,
  canSetOpening = false,
  accountId,
  onAccountChange,
  onShowDayBook,
  onAddTransfer,
}: {
  kind: 'bank' | 'cash';
  entries: BookEntry[];
  accounts: BookAccount[];
  period: { from: string; to: string };
  canEdit: boolean;
  /** May set the opening balance (manage_clients). */
  canSetOpening?: boolean;
  accountId: string;
  onAccountChange: (id: string) => void;
  onShowDayBook: () => void;
  /** Opens Add entry on "Bank ↔ Cash". */
  onAddTransfer?: () => void;
}) {
  const [editOpening, setEditOpening] = React.useState(false);
  const router = useRouter();
  const banks = accounts.filter((a) => a.kind === 'bank');
  const cash = accounts.find((a) => a.kind === 'cash');
  const chosen: BookAccount[] = kind === 'cash' ? (cash ? [cash] : []) : accountId === 'all' ? banks : banks.filter((a) => a.id === accountId);
  const ids = chosen.map((a) => a.id);
  const mine = React.useMemo(() => bookEntriesOf(entries, chosen), [entries, ids.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps
  const opening = chosen.reduce((s, a) => s + a.broughtForwardPaise, 0);
  const run = React.useMemo(() => runningBalance(opening, mine), [opening, mine]);
  const t = totals(mine);
  const rows = run.rows;
  const unknown = entries.filter((e) => e.bookAccountId == null).length;
  const endLabel = istDate(new Date(`${period.to}T12:00:00+05:30`).toISOString());
  const neg = kind === 'cash' ? firstNegative(rows, opening) : null;
  // The opening row is dated the later of the period start and the account's opening date.
  const since = chosen.length === 1 ? chosen[0]!.openingSince : null;
  const openingDay = since && since > period.from ? since : period.from;
  const single = chosen.length === 1 ? chosen[0]! : null;

  if (kind === 'bank' && !banks.length)
    return (
      <Card>
        <EmptyState icon={<Landmark size={20} />} title="No bank accounts for this client" body="Add the client's bank accounts on the client page. When a bank statement arrives, its account is created for you." />
      </Card>
    );
  if (kind === 'cash' && !cash)
    return (
      <Card>
        <EmptyState icon={<Wallet size={20} />} title="No Cash account yet" body="Every client gets a Cash account when the client is added. This one is missing — ask your administrator to check the client's accounts." />
      </Card>
    );

  const cashSet = !!cash && (cash.openingPaise !== 0 || !!cash.openingSince);
  const openingNote =
    kind === 'cash'
      ? cashSet
        ? since && since > period.from
          ? `Cash counted on ${istDate(`${since}T12:00:00+05:30`)}`
          : opening !== cash!.openingPaise
            ? 'Opening cash + cash entries before this period'
            : 'Cash in hand at the start'
        : opening !== 0
          ? 'Cash entries before this period (no opening cash set)'
          : 'No opening cash set — counted as ₹0'
      : chosen.length === 1 ? (chosen[0]!.openingSource === 'statement' ? 'From the first bank statement' : chosen[0]!.openingSource === 'none' ? 'No opening balance set' : 'From the account') : 'All banks together';

  const side =
    kind === 'cash' ? (
      <div className="flex flex-col gap-3">
        {neg && (neg.on || neg.lowestPaise < 0) ? (
          <Card role="note" className="flex gap-2 border-warn bg-warn-tint p-4 text-[13px] leading-relaxed text-warn">
            <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden />
            <span>
              {neg.on === 'opening' ? 'Cash in hand is below zero from the start' : <>Cash in hand went below zero on <span className="num font-medium">{istDate(`${neg.on}T12:00:00+05:30`)}</span></>} (lowest {inr(neg.lowestPaise)}).
              More cash was spent than received, so some cash received is probably not recorded — often cash withdrawn from the bank, or the opening cash.
            </span>
          </Card>
        ) : null}
        <Card className="flex flex-col gap-2 p-4 text-[13px] leading-relaxed text-text-2">
          <h3 className="flex items-center gap-1.5 text-sm font-medium text-text"><Info size={14} /> About the Cash Book</h3>
          <p>Cash entries are never checked against the bank, so they never show up as missing in bank.</p>
          <p>Entries go here when the message says cash, a bill says cash, or someone sets Paid via to Cash.</p>
          <p>
            Cash taken out of the bank (ATM, self cheque) or put into it is a <span className="font-medium text-text">Bank ↔ Cash</span> entry: it shows in both books and is not counted as money in or out.
            {canEdit && onAddTransfer ? (
              <>
                {' '}
                <button type="button" className="inline-flex min-h-11 items-center font-medium text-text underline underline-offset-2 lg:min-h-0" onClick={onAddTransfer}>Record one</button>
              </>
            ) : null}
          </p>
          {unknown ? (
            <p className="border-t border-line pt-2">
              {unknown} {unknown === 1 ? 'entry has' : 'entries have'} no Paid via yet. If any were paid in cash, set Paid via to Cash.{' '}
              <button type="button" className="inline-flex min-h-11 items-center font-medium text-text underline underline-offset-2 lg:min-h-0" onClick={onShowDayBook}>Open the Day Book</button>
            </p>
          ) : null}
        </Card>
      </div>
    ) : (
      <BankSide chosen={chosen} bookClosing={run.closingPaise} endLabel={endLabel} unknown={unknown} onShowDayBook={onShowDayBook} />
    );

  return (
    <div className="flex flex-col gap-3">
      {kind === 'bank' ? (
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="bank-account" className="text-[13px] text-text-2">Account</label>
          <Select id="bank-account" className="h-11 w-full text-sm sm:h-10 sm:w-72" value={accountId} onChange={(e) => onAccountChange(e.target.value)}>
            <option value="all">All banks</option>
            {banks.map((a) => (
              <option key={a.id} value={a.id}>{a.label}{a.archived ? ' (closed)' : ''}</option>
            ))}
          </Select>
        </div>
      ) : null}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat
          label={kind === 'cash' ? 'Opening cash in hand' : 'Opening balance'}
          value={
            <span className="flex items-center gap-1.5">
              <span className={cn('text-[20px] sm:text-[24px]', opening < 0 && 'text-bad')}>{inr(opening)}</span>
              {canSetOpening && single ? (
                <Button size="sm" variant="ghost" className="min-h-11 lg:min-h-8" aria-label="Set opening balance" onClick={() => setEditOpening(true)}><Pencil size={13} /></Button>
              ) : null}
            </span>
          }
          sub={openingNote}
        />
        <Stat label="Money in" value={<span className="text-[20px] text-ok sm:text-[24px]">{inr(t.inPaise)}</span>} sub={`${mine.filter((e) => e.direction === 'in').length} entries`} />
        <Stat label="Money out" value={<span className="text-[20px] sm:text-[24px]">{inr(t.outPaise)}</span>} sub={`${mine.filter((e) => e.direction === 'out').length} entries`} />
        <Stat label="Balance" value={<span className={cn('text-[20px] sm:text-[24px]', run.closingPaise < 0 && 'text-bad')}>{inr(run.closingPaise)}</span>} sub={`As per book on ${endLabel}`} />
      </div>

      <div className="grid gap-3 2xl:grid-cols-[minmax(0,1fr)_320px]">
        <div className="order-2 min-w-0 2xl:order-1">
          {rows.length === 0 ? (
            <Card>
              <EmptyState title={kind === 'cash' ? 'No cash entries in this period' : 'No entries for this account in this period'} body={kind === 'cash' ? 'Use Add entry to record cash handed over or received.' : 'Entries land here once their Paid via is this account. Set Paid via in the Day Book for entries marked Not known yet.'} />
            </Card>
          ) : (
            <>
              <Card className="hidden overflow-hidden xl:block">
                <div role="table" aria-label={kind === 'cash' ? 'Cash Book' : 'Bank Book'} aria-rowcount={rows.length + 1}>
                  <div role="row" className="grid border-b border-line bg-surface-2 px-3" style={{ gridTemplateColumns: TEMPLATE }}>
                    {['Date', 'Party', 'Narration', 'Money in', 'Money out', 'Balance', 'Proof', 'Reconciled'].map((h) => (
                      <div role="columnheader" key={h} className={cn('micro px-2 py-2.5', ['Money in', 'Money out', 'Balance'].includes(h) && 'text-right')}>{h}</div>
                    ))}
                  </div>
                  <div role="row" className="grid h-11 items-center border-b border-line bg-surface-2/50 px-3 text-sm" style={{ gridTemplateColumns: TEMPLATE }}>
                    <div role="cell" className="num px-2 text-[13px]">{istDate(new Date(`${openingDay}T12:00:00+05:30`).toISOString())}</div>
                    <div role="cell" className="col-span-4 px-2 font-medium">Opening balance</div>
                    <div role="cell" className="num px-2 text-right font-medium">{inr(opening)}</div>
                  </div>
                  <VirtualRows
                    items={rows}
                    rowHeight={ROW_H}
                    keyOf={(r) => r.entry.id}
                    testId={`${kind}-book-scroll`}
                    className="max-h-[calc(100dvh-440px)] min-h-[280px]"
                    render={({ entry: e, balancePaise }) => (
                      <div role="row" className="grid h-full items-center border-b border-line px-3 text-sm hover:bg-surface-2" style={{ gridTemplateColumns: TEMPLATE }}>
                        <div role="cell" className="num truncate px-2 text-[13px]">{istDate(e.txnAt)}</div>
                        <div role="cell" className="flex min-w-0 items-center gap-1.5 px-2">
                          {e.transferId ? <ArrowLeftRight size={13} className="shrink-0 text-text-3" aria-label="Bank ↔ Cash" /> : null}
                          <span className="truncate">{e.partyName ?? <span className="text-text-3">—</span>}</span>
                        </div>
                        <div role="cell" className="truncate px-2 text-text-2">{e.narration ?? <span className="text-text-3">—</span>}</div>
                        <div role="cell" className="px-2"><EntryAmount entry={e} side="in" /></div>
                        <div role="cell" className="px-2"><EntryAmount entry={e} side="out" /></div>
                        <div role="cell" className={cn('num px-2 text-right font-medium', balancePaise < 0 && 'text-bad')}>{inr(balancePaise)}</div>
                        <div role="cell" className="px-2"><EntryProofButton entry={e} canEdit={canEdit} onChanged={() => router.refresh()} /></div>
                        <div role="cell" className="px-2"><TallyBadge chip={e.tally} /></div>
                      </div>
                    )}
                  />
                  <div className="flex flex-wrap items-center justify-end gap-x-5 border-t border-line px-5 py-2.5 text-[13px] text-text-2">
                    <span>Closing balance <span className="num font-semibold text-text">{inr(run.closingPaise)}</span></span>
                  </div>
                </div>
              </Card>
              <div className="flex flex-col gap-2 xl:hidden">
                <div className="flex items-center justify-between rounded-[var(--radius)] border border-line bg-surface-2/50 px-4 py-3 text-sm">
                  <span><span className="font-medium">Opening</span> <span className="num text-[12px] text-text-3">{istDate(new Date(`${openingDay}T12:00:00+05:30`).toISOString())}</span></span>
                  <span className={cn('num font-medium', opening < 0 && 'text-bad')}>{inr(opening)}</span>
                </div>
                <VirtualRows
                  items={rows}
                  rowHeight={96}
                  keyOf={(r) => r.entry.id}
                  className="h-[calc(100dvh-360px)] min-h-[320px] rounded-[var(--radius)] border border-line bg-surface"
                  render={({ entry: e, balancePaise }) => (
                    <div className="flex h-full flex-col justify-center gap-1 border-b border-line px-4">
                      <a href={`/t/${e.id}`} className="flex min-h-11 items-baseline justify-between gap-2">
                        <span className="flex min-w-0 items-center gap-1.5 font-medium">{e.transferId ? <ArrowLeftRight size={13} className="shrink-0 text-text-3" aria-label="Bank ↔ Cash" /> : null}<span className="truncate">{e.partyName ?? 'No party yet'}</span></span>
                        <span className={cn('num shrink-0 font-semibold', e.direction === 'in' && 'text-ok')}>{e.direction === 'in' ? '+' : '−'}{inr(e.amountPaise)}</span>
                      </a>
                      <div className="flex items-center justify-between gap-2 text-[12px] text-text-3">
                        <span className="num">{istDate(e.txnAt)}</span>
                        <span className="flex items-center gap-1"><EntryProofButton entry={e} canEdit={canEdit} onChanged={() => router.refresh()} /><TallyBadge chip={e.tally} /></span>
                        <span className={cn('num', balancePaise < 0 && 'text-bad')}>Bal {inr(balancePaise)}</span>
                      </div>
                    </div>
                  )}
                />
                <div className="flex items-center justify-between rounded-[var(--radius)] border border-line bg-surface-2/50 px-4 py-3 text-sm">
                  <span className="font-medium">Closing</span>
                  <span className={cn('num font-semibold', run.closingPaise < 0 && 'text-bad')}>{inr(run.closingPaise)}</span>
                </div>
              </div>
            </>
          )}
        </div>
        <div className="order-1 2xl:order-2">{side}</div>
      </div>
      {editOpening && single ? <OpeningDialog account={single} onClose={() => setEditOpening(false)} onSaved={() => router.refresh()} /> : null}
    </div>
  );
}

function BankSide({ chosen, bookClosing, endLabel, unknown, onShowDayBook }: { chosen: BookAccount[]; bookClosing: number; endLabel: string; unknown: number; onShowDayBook: () => void }) {
  const withBal = chosen.filter((a) => a.bankClosing);
  const missing = chosen.filter((a) => !a.bankClosing);
  const bank = withBal.length && !missing.length ? { paise: withBal.reduce((s, a) => s + a.bankClosing!.paise, 0), at: withBal.map((a) => a.bankClosing!.at).sort().at(-1)! } : null;
  const note = bankNote(bookClosing, bank);
  return (
    <Card className="flex flex-col gap-3 p-4 text-[13px] leading-relaxed">
      <h3 className="flex items-center gap-1.5 text-sm font-medium"><Landmark size={14} /> Bank statement check</h3>
      {bank ? (
        <>
          <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1">
            <dt className="text-text-2">Bank statement balance</dt>
            <dd className="num text-right font-medium">{inr(bank.paise)}</dd>
            <dt className="text-text-3">as on</dt>
            <dd className="num text-right text-text-3">{istDate(bank.at)}</dd>
            <dt className="text-text-2">Balance as per book</dt>
            <dd className="num text-right font-medium">{inr(bookClosing)}</dd>
            <dt className="text-text-2">Difference</dt>
            <dd className={cn('num text-right font-semibold', note.diffPaise ? 'text-warn' : 'text-ok')}>{inr(Math.abs(note.diffPaise ?? 0))}</dd>
          </dl>
          <p className={cn('rounded-[var(--radius-sm)] px-3 py-2', note.kind === 'same' ? 'bg-ok-tint text-ok' : 'bg-warn-tint text-warn')}>
            {note.kind === 'same'
              ? 'The book and the bank statement agree.'
              : note.kind === 'bank_higher'
                ? `The bank shows ${inr(Math.abs(note.diffPaise!))} more than the book. Some money in may not have a proof yet, or some money out was recorded that never left the bank.`
                : `The book shows ${inr(note.diffPaise!)} more than the bank. Some money out may not have a proof yet, or some money in was recorded that is not in the bank.`}
          </p>
          <p className="text-text-3">The bank balance is the last statement line on or before {endLabel}.</p>
        </>
      ) : (
        <p className="text-text-2">
          {missing.length === chosen.length
            ? `No statement for ${missing.map((a) => a.label).join(', ')} up to ${endLabel} — ask the client to send it in the group.`
            : `No statement yet for ${missing.map((a) => a.label).join(', ')} up to ${endLabel}, so the banks can't be compared together. Pick one bank, or ask the client to send the missing statement in the group.`}
        </p>
      )}
      {unknown ? (
        <p className="border-t border-line pt-3 text-text-2">
          {unknown} {unknown === 1 ? 'entry has' : 'entries have'} no Paid via yet and {unknown === 1 ? 'is' : 'are'} not in any bank book.{' '}
          <button type="button" className="inline-flex min-h-11 items-center font-medium text-text underline underline-offset-2 lg:min-h-0" onClick={onShowDayBook}>Set it in the Day Book</button>
        </p>
      ) : null}
    </Card>
  );
}
