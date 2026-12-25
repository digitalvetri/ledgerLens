import { useEffect, useMemo, useRef, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileUp, MessageCircle, Pencil, Upload, Link2, Unlink, Wand2, X, Undo2 } from 'lucide-react';
import { Button } from '../components/Button';
import { useToast } from '../components/Toast';
import { confirmAction } from '../components/ConfirmDialog';
import { bookkeepingAccountingApi, bookkeepingApi, statementReadApi, openingNote, type StatementLine, type CategorizeProposal, type StatementReadResult } from '../lib/bookkeeping';
import { DataTable, Money, DrCr, Panel, Loading, ErrorNote, usePeriod, ReportHeader, parseCsv } from '../ui';
import type { ApiError } from '../lib/api';

/** The ledger auto-posting uses while a payment's bank is not known. It never has a statement. */
const UNKNOWN_BANK = 'Bank (not known yet)';
const accountKey = (companyId: string) => `books.banking.account.${companyId}`;
// (Storage can be blocked in the browser: the pick is then kept only while the page is open.)
const savedAccount = (companyId: string) => { try { return localStorage.getItem(accountKey(companyId)); } catch { return null; } };
const saveAccount = (companyId: string, ledgerId: string) => { try { localStorage.setItem(accountKey(companyId), ledgerId); } catch { /* not kept */ } };

/**
 * /banking — bank accounts, the bank book, statement import and
 * reconciliation.
 *
 * Matching a statement line to a book entry records WHEN the bank saw it.
 * It never edits an amount: a genuine difference stays visible as a
 * reconciling item, which is the only useful kind of reconciliation.
 */
export function BookkeepingBanking() {
  const { companyId = '' } = useParams();
  const { from, to } = usePeriod();
  const [picked, setPicked] = useState<{ companyId: string; ledgerId: string } | null>(null);
  const [tab, setTab] = useState<'book' | 'statement' | 'reconcile'>('book');
  const base = `/companies/${companyId}`;

  const accountsQ = useQuery({
    queryKey: ['tally.bankAccounts', companyId, to],
    queryFn: () => bookkeepingAccountingApi.bankAccounts(companyId, to),
  });
  // The stand-in works in the background: it shows only while a payment waits in it for its bank.
  const accounts = (accountsQ.data?.items ?? []).filter((a) => a.ledger_name !== UNKNOWN_BANK || a.has_entries || a.unmatched_statement_lines > 0);
  // The account picked last for this company, else the first real one: never the stand-in for a bank not known yet.
  const chosen = picked?.companyId === companyId ? picked.ledgerId : savedAccount(companyId);
  const ledgerId = (accounts.find((a) => a.ledger_id === chosen) ?? accounts.find((a) => a.ledger_name !== UNKNOWN_BANK) ?? accounts[0])?.ledger_id ?? '';
  const select = (id: string) => { setPicked({ companyId, ledgerId: id }); saveAccount(companyId, id); };

  if (accountsQ.isLoading) return <Loading />;
  if (accountsQ.isError) return <ErrorNote message={(accountsQ.error as Error).message} />;
  if (!accounts.length) {
    return (
      <div>
        <ReportHeader title="Banking" />
        <Panel>
          <div className="px-3 py-6 text-13 text-neutral-500">
            No bank ledgers yet. Create a ledger under <strong>Bank Accounts</strong> in{' '}
            <Link to={`${base}/masters/ledgers`} className="text-gold hover:underline">Ledgers</Link>, then come back here to import a statement.
          </div>
        </Panel>
      </div>
    );
  }

  return (
    <div data-testid="tally-banking">
      <ReportHeader title="Banking" subtitle={`${from} to ${to}`} />

      <div className="grid grid-cols-1 md:grid-cols-3 gap-2 mb-4">
        {accounts.map((a) => (
          <button
            key={a.ledger_id}
            type="button"
            onClick={() => select(a.ledger_id)}
            className={`text-left bg-white border rounded p-3 ${a.ledger_id === ledgerId ? 'border-gold' : 'border-neutral-200 hover:border-neutral-300'}`}
          >
            <div className="text-13 font-medium text-neutral-900 truncate">{a.ledger_name}</div>
            <div className="text-11 text-neutral-500">{a.account_number ?? 'No account number on the ledger'}</div>
            <div className="text-14 font-semibold mt-1"><DrCr paise={a.book_balance_paise} /></div>
            {a.unmatched_statement_lines > 0 ? (
              <div className="text-11 text-amber-700 mt-1">{a.unmatched_statement_lines} unmatched statement line{a.unmatched_statement_lines === 1 ? '' : 's'}</div>
            ) : null}
          </button>
        ))}
      </div>

      <div className="flex gap-1 mb-3 print:hidden">
        {(['book', 'statement', 'reconcile'] as const).map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => setTab(t)}
            className={`h-8 px-3 text-12 rounded border ${tab === t ? 'bg-neutral-100 border-neutral-300 text-neutral-900 font-medium' : 'bg-white border-neutral-200 text-neutral-600 hover:bg-neutral-50'}`}
          >
            {t === 'book' ? 'Bank book' : t === 'statement' ? 'Statement' : 'Reconciliation'}
          </button>
        ))}
      </div>

      {tab === 'book' ? <BankBook companyId={companyId} ledgerId={ledgerId} from={from} to={to} base={base} /> : null}
      {tab === 'statement' ? <StatementTab companyId={companyId} ledgerId={ledgerId} /> : null}
      {tab === 'reconcile' ? <ReconcileTab companyId={companyId} ledgerId={ledgerId} to={to} /> : null}
    </div>
  );
}

function BankBook({ companyId, ledgerId, from, to, base }: { companyId: string; ledgerId: string; from: string; to: string; base: string }) {
  const q = useQuery({
    queryKey: ['tally.bankBook', companyId, ledgerId, from, to],
    enabled: Boolean(ledgerId),
    queryFn: () => bookkeepingAccountingApi.bankBook(companyId, ledgerId, { from, to }),
  });
  if (q.isLoading) return <Loading />;
  if (q.isError) return <ErrorNote message={(q.error as Error).message} />;
  const d = q.data!;
  return (
    <Panel title={`${d.ledger.name} — bank book`}>
      <div className="px-3 py-2 border-b border-neutral-100 flex flex-wrap gap-4 text-12">
        <span className="text-neutral-500">Opening <DrCr paise={d.opening_paise} /></span>
        <span className="text-neutral-500">Closing <DrCr paise={d.closing_paise} /></span>
        <span className="text-neutral-500">Unreconciled <Money paise={Math.abs(d.unreconciled_paise)} /></span>
      </div>
      <DataTable
        minWidth="820px"
        rows={d.rows}
        rowKey={(r) => r.entry_id}
        columns={[
          { key: 'date', label: 'Date', value: (r) => r.date },
          { key: 'voucher', label: 'Voucher', value: (r) => r.voucher_number, render: (r) => <Link to={`${base}/vouchers/${r.voucher_id}`} className="text-neutral-900 hover:text-gold">{r.voucher_number}</Link> },
          { key: 'particulars', label: 'Particulars', value: (r) => r.particulars },
          { key: 'in', label: 'Deposit', align: 'right', value: (r) => r.deposit_paise / 100, render: (r) => <Money paise={r.deposit_paise} /> },
          { key: 'out', label: 'Withdrawal', align: 'right', value: (r) => r.withdrawal_paise / 100, render: (r) => <Money paise={r.withdrawal_paise} /> },
          { key: 'balance', label: 'Balance', align: 'right', value: (r) => r.running_balance_paise / 100, render: (r) => <DrCr paise={r.running_balance_paise} /> },
          { key: 'recon', label: 'Bank date', align: 'center', value: (r) => r.bank_date ?? '', render: (r) => (r.reconciled ? <span className="text-11 text-emerald-700">{r.bank_date}</span> : <span className="text-11 text-neutral-400">unreconciled</span>) },
        ]}
        empty="No bank movement in this period."
      />
    </Panel>
  );
}

function StatementTab({ companyId, ledgerId }: { companyId: string; ledgerId: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [csv, setCsv] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState('all');
  const [autoOpen, setAutoOpen] = useState(false);
  // Any bank's own file (Excel, CSV, net-banking PDF, scan / photo) is read into the box below, in its columns.
  const fileInput = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [password, setPassword] = useState('');
  const [needsPassword, setNeedsPassword] = useState(false);
  const [readNote, setReadNote] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const readM = useMutation({
    mutationFn: (f: File) => statementReadApi.read(companyId, ledgerId, f, password || undefined),
    onSuccess: (r) => {
      setCsv(linesToCsv(r.lines));
      setReadNote(describeRead(r));
      setNeedsPassword(false);
      setErr(null);
    },
    onError: (e: ApiError) => {
      setReadNote(null);
      if (e.code === 'needs_password' || e.code === 'wrong_password') setNeedsPassword(true);
      setErr(e.message);
    },
  });
  const pick = (f: File | null) => {
    setFile(f); setErr(null); setReadNote(null); setNeedsPassword(false); setPassword('');
    if (fileInput.current) fileInput.current.value = '';
    if (f) readM.mutate(f);
  };
  // A file dropped anywhere on this tab is read (instead of Chrome opening it in place of the page).
  const pickRef = useRef(pick);
  pickRef.current = pick;
  useEffect(() => {
    const hasFile = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');
    const over = (e: DragEvent) => { if (hasFile(e)) { e.preventDefault(); setDragging(true); } };
    const leave = (e: DragEvent) => { if (!e.relatedTarget) setDragging(false); };
    const drop = (e: DragEvent) => {
      if (!hasFile(e)) return;
      e.preventDefault();
      setDragging(false);
      const f = e.dataTransfer?.files?.[0];
      if (f) pickRef.current(f);
    };
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => { window.removeEventListener('dragover', over); window.removeEventListener('dragleave', leave); window.removeEventListener('drop', drop); };
  }, []);

  const linesQ = useQuery({
    queryKey: ['tally.statementLines', companyId, ledgerId, statusFilter],
    enabled: Boolean(ledgerId),
    queryFn: () => bookkeepingAccountingApi.statementLines(companyId, ledgerId, { status: statusFilter }),
  });
  const unmatchedCount = (linesQ.data?.items ?? []).filter((l) => l.status === 'unmatched').length;
  // Every line, whatever the filter: for the "matched to your vouchers / not in books" summary.
  const allQ = useQuery({
    queryKey: ['tally.statementLines', companyId, ledgerId, 'all'],
    enabled: Boolean(ledgerId),
    queryFn: () => bookkeepingAccountingApi.statementLines(companyId, ledgerId, { status: 'all' }),
  });
  const total = allQ.data?.items.length ?? 0;
  const matchedCount = (allQ.data?.items ?? []).filter((l) => l.status === 'matched').length;
  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ['tally.statementLines', companyId, ledgerId] });
    await qc.invalidateQueries({ queryKey: ['tally.bankAccounts', companyId] });
    await qc.invalidateQueries({ queryKey: ['tally.bankBook', companyId] });
    await qc.invalidateQueries({ queryKey: ['tally.reconciliation', companyId] });
  };
  // Ask the client in their WhatsApp group about lines with no voucher (one message, up to 20 lines, you confirm first).
  const askedQ = useQuery({
    queryKey: ['tally.statementLines', companyId, ledgerId, 'asked'],
    enabled: Boolean(ledgerId) && total > matchedCount,
    queryFn: () => statementReadApi.lineReasons(companyId, ledgerId),
  });
  const askedAt = new Map((askedQ.data?.items ?? []).map((x) => [x.line_id, x.asked_at]));
  const notAsked = (allQ.data?.items ?? []).filter((l) => l.status !== 'matched' && !askedAt.get(l.id));
  const askM = useMutation({
    mutationFn: (ids: string[]) => statementReadApi.askClient(companyId, ids),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['tally.statementLines', companyId, ledgerId, 'asked'] });
      toast.push('success', 'Message sent in the client\'s WhatsApp group.');
    },
    onError: (e: ApiError) => toast.push('error', e.message),
  });
  const ask = async (lines: StatementLine[]) => {
    const pick = [...lines].sort((a, b) => a.date.localeCompare(b.date)).slice(0, 20);
    if (!pick.length) return;
    const one = (l: StatementLine) => `₹${((l.debit_paise || l.credit_paise) / 100).toLocaleString('en-IN')} ${l.debit_paise ? 'paid' : 'received'} on ${l.date} (${l.description.slice(0, 40)})`;
    const text = pick.length === 1
      ? `Please send the bill or payment screenshot for ${one(pick[0]!)}.`
      : [`Please send the bill or payment screenshot for these ${pick.length} bank transactions:`, ...pick.map((l, i) => `${i + 1}. ${one(l)}`)].join('\n');
    const more = lines.length > pick.length ? `\n\n(${lines.length - pick.length} more after this: ask again for the rest.)` : '';
    if (await confirmAction(`This message will be sent in the client's WhatsApp group:\n\n${text}${more}`, { title: 'Ask the client', action: 'Send' })) {
      askM.mutate(pick.map((l) => l.id));
    }
  };

  // Wrong file uploaded: take the latest import back out, then upload the right statement.
  const undoM = useMutation({
    mutationFn: () => bookkeepingAccountingApi.undoLastStatementImport(companyId, ledgerId),
    onSuccess: async (r) => {
      await refresh();
      toast.push('success', `Last import undone: ${r.removed} line${r.removed === 1 ? '' : 's'} removed${r.unmatched ? `, ${r.unmatched} match${r.unmatched === 1 ? '' : 'es'} released` : ''}. You can upload the right statement now.`);
    },
    onError: (e: ApiError) => setErr(e.message),
  });
  const undo = async () => {
    if (await confirmAction('Remove all the lines from the last statement you imported for this bank? Your vouchers are not touched; any matches to them are released. Then upload the right statement.', { title: 'Undo last import', action: 'Undo import' })) undoM.mutate();
  };

  // Re-run after vouchers are added later (statement first, vouchers after).
  const findM = useMutation({
    mutationFn: () => statementReadApi.autoMatch(companyId, ledgerId),
    onSuccess: async (m) => {
      await refresh();
      toast.push('success', m.matched ? `${m.matched} more line${m.matched === 1 ? '' : 's'} matched to your vouchers.` : 'No more lines could be matched with certainty.');
    },
    onError: (e: ApiError) => setErr(e.message),
  });

  const importM = useMutation({
    mutationFn: async () => {
      const { rows } = parseCsv(csv);
      const parsed = rows.map((r) => ({
        date: normaliseDate(r.date ?? r.txn_date ?? r.value_date ?? ''),
        description: r.description ?? r.narration ?? r.particulars ?? '',
        ref_number: r.ref ?? r.reference ?? r.cheque_no ?? null,
        debit_paise: money(r.debit ?? r.withdrawal ?? ''),
        credit_paise: money(r.credit ?? r.deposit ?? ''),
        balance_paise: r.balance ? money(r.balance) : null,
      })).filter((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.date) && (r.debit_paise || r.credit_paise));
      const importAndMatch = async (lines: Parameters<typeof bookkeepingAccountingApi.importStatement>[2]) => {
        const imported = await bookkeepingAccountingApi.importStatement(companyId, ledgerId, lines);
        const matched = await statementReadApi.autoMatch(companyId, ledgerId);
        return { ...imported, matched };
      };
      if (parsed.length) return importAndMatch(parsed);
      // Not in these columns (another bank's layout, or copied from Excel): let the statement reader work it out.
      const text = csv.includes('\t') ? tabsToCsv(csv) : csv;
      const read = await statementReadApi.read(companyId, ledgerId, new File([text], 'pasted.csv', { type: 'text/csv' }))
        .catch(() => { throw new Error('Could not read these rows. Paste the statement with its heading row, or choose the bank\'s file.'); });
      if (!read.lines.length) throw new Error('No transactions found in the pasted text.');
      return importAndMatch(read.lines);
    },
    onSuccess: async (r) => {
      await refresh();
      setStatusFilter('all');
      toast.push('success', `${r.imported} line${r.imported === 1 ? '' : 's'} imported${r.duplicates_skipped ? `, ${r.duplicates_skipped} duplicate skipped` : ''} · ${r.matched.matched} matched to your vouchers · ${r.matched.not_in_books} not in books.${openingNote(r.opening)}`);
      setCsv('');
      setFile(null);
      setReadNote(null);
    },
    onError: (e: Error) => setErr(e.message),
  });

  return (
    <div className="space-y-4">
      <Panel title="Import a statement">
        <div className="p-3">
          <p className="text-12 text-neutral-500 mb-2">
            Choose or drop the bank&apos;s own statement, from any bank: Excel, CSV, the net-banking PDF, or a scan / photo. It is read
            into the box below as <code className="text-11">date, description, debit, credit, balance, ref</code>; check it, then import.
            You can also paste rows in any bank&apos;s layout. Rows that duplicate an already-imported line are skipped.
          </p>
          <input ref={fileInput} type="file" className="hidden" accept=".csv,.xlsx,.pdf,.txt,image/*"
            onChange={(e) => pick(e.target.files?.[0] ?? null)} />
          <button type="button" data-testid="statement-drop" onClick={() => fileInput.current?.click()} disabled={readM.isPending}
            className={`w-full mb-2 rounded border-2 border-dashed px-3 py-5 text-center transition-colors ${dragging ? 'border-gold bg-neutral-50' : 'border-neutral-300 hover:border-gold'}`}>
            <FileUp size={20} className="mx-auto mb-1 text-gold" />
            <div className="text-13 font-medium text-neutral-900">
              {readM.isPending ? `Reading ${file?.name ?? 'the statement'}…` : dragging ? 'Drop the statement to read it' : 'Choose file, or drag the bank statement here'}
            </div>
            <div className="text-11 text-neutral-500 mt-0.5">Excel, CSV, net-banking PDF, or a scan / photo · any bank</div>
            {file && !readM.isPending ? <div className="text-12 text-neutral-600 mt-1 truncate" title={file.name}>{file.name}</div> : null}
          </button>
          <div className="flex flex-wrap items-center gap-2 mb-2">
            {needsPassword && file ? (
              <>
                <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="PDF password"
                  className="h-7 px-2 text-12 border border-neutral-300 rounded focus:outline-none focus:border-gold" />
                <Button size="sm" variant="secondary" onClick={() => readM.mutate(file)} disabled={!password || readM.isPending}>Open</Button>
              </>
            ) : null}
          </div>
          <textarea
            value={csv} onChange={(e) => { setCsv(e.target.value); setReadNote(null); }} rows={readNote ? 10 : 5}
            placeholder={'Or paste the rows here (any bank layout).\n\ndate,description,debit,credit,balance\n2026-04-15,NEFT XYZ CUSTOMERS,,100000,540000'}
            className="w-full px-2 py-1 text-12 font-mono border border-neutral-300 rounded focus:outline-none focus:border-gold"
          />
          {readNote ? <div className="text-12 text-neutral-600 mt-2 whitespace-pre-line">{readNote}</div> : null}
          {err ? <div className="text-12 text-danger mt-2">{err}</div> : null}
          <div className="mt-2">
            <Button size="sm" variant="primary" onClick={() => { setErr(null); importM.mutate(); }} disabled={!csv.trim() || importM.isPending || readM.isPending}>
              <Upload size={13} className="mr-1" /> {importM.isPending ? 'Importing…' : 'Import lines'}
            </Button>
            {total ? (
              <Button size="sm" variant="secondary" className="ml-2" onClick={() => { setErr(null); void undo(); }} disabled={undoM.isPending || importM.isPending}
                title="Uploaded the wrong statement? Remove the lines of the last import, then upload the right one.">
                <Undo2 size={13} className="mr-1" /> {undoM.isPending ? 'Undoing…' : 'Undo last import'}
              </Button>
            ) : null}
          </div>
        </div>
      </Panel>

      <Panel
        title="Statement lines"
        actions={
          <div className="flex items-center gap-2">
            <Button size="sm" variant="secondary" onClick={() => void ask(notAsked)} disabled={!notAsked.length || askM.isPending}
              title="One WhatsApp message in the client's group asking for the bill / screenshot of the lines not in the books.">
              <MessageCircle size={13} className="mr-1" /> Ask client{notAsked.length ? ` (${Math.min(notAsked.length, 20)})` : ''}
            </Button>
            <Button size="sm" variant="secondary" onClick={() => findM.mutate()} disabled={total === matchedCount || findM.isPending}
              title="Link lines to the vouchers in the books where the UTR / reference, or the only same-amount voucher within 7 days, makes it certain.">
              <Link2 size={13} className="mr-1" /> {findM.isPending ? 'Matching…' : 'Find my vouchers'}
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setAutoOpen(true)} disabled={unmatchedCount === 0}>
              <Wand2 size={13} className="mr-1" /> Auto-categorize{unmatchedCount ? ` (${unmatchedCount})` : ''}
            </Button>
            <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="h-7 px-1 text-12 border border-neutral-300 rounded bg-white">
              <option value="all">All lines</option>
              <option value="matched">My vouchers (matched)</option>
              <option value="unmatched">Not in books</option>
            </select>
          </div>
        }
      >
        {total ? (
          <div className="px-3 py-2 text-12 border-b border-neutral-100 flex flex-wrap gap-x-4 gap-y-1" data-testid="match-summary">
            <span className="text-emerald-700 font-medium">✓ {matchedCount} matched to your vouchers</span>
            <span className="text-amber-700">{total - matchedCount} not in books (no voucher yet)</span>
            <span className="text-neutral-500">{total} bank lines</span>
          </div>
        ) : null}
        {linesQ.isLoading ? <div className="p-3 text-13 text-neutral-500">Loading…</div> : (
          <DataTable
            minWidth="760px"
            rows={linesQ.data?.items ?? []}
            rowKey={(r) => r.id}
            columns={[
              { key: 'date', label: 'Date', value: (r) => r.date },
              { key: 'desc', label: 'Description', value: (r) => r.description },
              { key: 'debit', label: 'Withdrawal', align: 'right', value: (r) => r.debit_paise / 100, render: (r) => <Money paise={r.debit_paise} /> },
              { key: 'credit', label: 'Deposit', align: 'right', value: (r) => r.credit_paise / 100, render: (r) => <Money paise={r.credit_paise} /> },
              { key: 'status', label: 'Status', value: (r) => r.status, render: (r) => (
                <span className="inline-flex items-center gap-3">
                  <MatchCell companyId={companyId} ledgerId={ledgerId} line={r} />
                  {r.status !== 'matched' ? (
                    askedAt.get(r.id)
                      ? <span className="text-11 text-neutral-500 whitespace-nowrap" title={new Date(askedAt.get(r.id)!).toLocaleString('en-IN')}>Asked {new Date(askedAt.get(r.id)!).toLocaleDateString('en-IN')}</span>
                      : <button type="button" onClick={() => void ask([r])} className="text-12 text-gold hover:underline inline-flex items-center gap-1 whitespace-nowrap"><MessageCircle size={12} /> Ask</button>
                  ) : null}
                  {r.status !== 'matched' ? <RemarkCell companyId={companyId} line={r} /> : null}
                </span>
              ) },
            ]}
            empty="No statement lines imported for this account yet."
          />
        )}
      </Panel>

      {autoOpen ? <AutoCategorizeModal companyId={companyId} ledgerId={ledgerId} onClose={() => setAutoOpen(false)} /> : null}
    </div>
  );
}

/**
 * Walks every unmatched statement line on this bank ledger, fetches the
 * backend's proposals (rule / party / none) and shows a table where the
 * operator can override counter-ledger / voucher-type per row before
 * committing. One confirmed row = one Receipt or Payment voucher posted via
 * the standard writer. Lines already matched are skipped by the backend.
 */
function AutoCategorizeModal({ companyId, ledgerId, onClose }: { companyId: string; ledgerId: string; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const proposeQ = useQuery({
    queryKey: ['tally.categorize.propose', companyId, ledgerId],
    queryFn: () => bookkeepingAccountingApi.proposeCategorize(companyId, ledgerId),
  });
  const ledgersQ = useQuery({
    queryKey: ['tally.ledgers.all', companyId],
    queryFn: () => bookkeepingApi.listLedgers(companyId),
  });

  // Keyed by lineId so edits don't rebuild as the list reorders.
  const [edits, setEdits] = useState<Record<string, { counterLedgerId: string; voucherType: 'receipt' | 'payment' }>>({});
  const [skipped, setSkipped] = useState<Set<string>>(new Set());

  const proposals = useMemo(() => proposeQ.data?.proposals ?? [], [proposeQ.data]);
  const effective = useMemo(() => proposals.map((p) => ({
    ...p,
    counterLedgerId: edits[p.lineId]?.counterLedgerId ?? p.counterLedgerId,
    voucherType: edits[p.lineId]?.voucherType ?? p.voucherType,
  })), [proposals, edits]);
  // A line with no account chosen is not posted: it stays unmatched.
  const toPost = effective.filter((p) => !skipped.has(p.lineId) && p.counterLedgerId);
  const unchosen = effective.filter((p) => !skipped.has(p.lineId) && !p.counterLedgerId).length;

  const commitM = useMutation({
    mutationFn: () => bookkeepingAccountingApi.commitCategorize(companyId, ledgerId, toPost.map((p) => ({
      line_id: p.lineId, counter_ledger_id: p.counterLedgerId, voucher_type: p.voucherType,
    }))),
    onSuccess: async (r) => {
      await qc.invalidateQueries({ queryKey: ['tally.statementLines', companyId, ledgerId] });
      await qc.invalidateQueries({ queryKey: ['tally.bankAccounts', companyId] });
      await qc.invalidateQueries({ queryKey: ['tally.bankBook', companyId, ledgerId] });
      if (r.errorCount > 0) {
        toast.push('error', `${r.posted} posted, ${r.errorCount} failed. First error: ${r.errors[0]?.message ?? ''}`);
      } else {
        toast.push('success', `${r.posted} voucher${r.posted === 1 ? '' : 's'} posted${r.skipped ? `, ${r.skipped} skipped` : ''}.`);
        onClose();
      }
    },
    onError: (e: Error) => toast.push('error', e.message),
  });

  const ledgerOptions = ledgersQ.data?.items ?? [];
  const sourceBadge = (s: CategorizeProposal['source']) => {
    const map: Record<CategorizeProposal['source'], { label: string; cls: string }> = {
      db_rule:      { label: 'Rule',    cls: 'bg-emerald-50 text-emerald-700' },
      default_rule: { label: 'Default', cls: 'bg-sky-50 text-sky-700' },
      party_match:  { label: 'Party',   cls: 'bg-gold-tint text-gold-ink' },
      none:         { label: 'Choose',  cls: 'bg-amber-50 text-amber-700' },
    };
    const m = map[s];
    return <span className={`text-10 px-1.5 py-0.5 rounded ${m.cls}`}>{m.label}</span>;
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="bg-white rounded shadow-lg w-full max-w-[1100px] max-h-[90vh] flex flex-col">
        <div className="px-5 py-3 border-b border-neutral-200 flex items-center justify-between">
          <div>
            <h2 className="text-14 font-semibold text-neutral-900">Auto-categorize unmatched lines</h2>
            <p className="text-12 text-neutral-500 mt-0.5">
              Each row below becomes a Receipt or Payment voucher on confirm. Check the counter-ledger on every row first. A row with no ledger chosen is not posted and stays unmatched.
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="text-neutral-400 hover:text-neutral-700"><X size={16} /></button>
        </div>

        <div className="flex-1 overflow-y-auto">
          {proposeQ.isLoading || ledgersQ.isLoading ? (
            <div className="p-6 text-13 text-neutral-500">Loading proposals…</div>
          ) : proposeQ.isError ? (
            <div className="p-6 text-13 text-danger">{(proposeQ.error as Error).message}</div>
          ) : proposals.length === 0 ? (
            <div className="p-6 text-13 text-neutral-500">Nothing to categorize — all lines on this account are matched.</div>
          ) : (
            <table className="w-full text-12">
              <thead className="bg-neutral-50 sticky top-0">
                <tr className="text-left text-neutral-500 border-b border-neutral-200">
                  <th className="px-3 py-2 w-[90px]">Date</th>
                  <th className="px-3 py-2">Description</th>
                  <th className="px-3 py-2 w-[90px] text-right">Debit</th>
                  <th className="px-3 py-2 w-[90px] text-right">Credit</th>
                  <th className="px-3 py-2 w-[110px]">Type</th>
                  <th className="px-3 py-2 w-[260px]">Counter-ledger</th>
                  <th className="px-3 py-2 w-[90px]">Source</th>
                  <th className="px-3 py-2 w-[60px] text-right">Skip</th>
                </tr>
              </thead>
              <tbody>
                {effective.map((p) => {
                  const isSkipped = skipped.has(p.lineId);
                  return (
                    <tr key={p.lineId} className={`border-b border-neutral-100 ${isSkipped ? 'opacity-40' : ''}`}>
                      <td className="px-3 py-2 text-neutral-700">{p.date}</td>
                      <td className="px-3 py-2 text-neutral-900">
                        <div className="truncate max-w-[380px]" title={p.description}>{p.description}</div>
                        <div className="text-11 text-neutral-500 mt-0.5">{p.matchedBy}</div>
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums text-neutral-700">{p.debitPaise ? (p.debitPaise / 100).toLocaleString('en-IN') : ''}</td>
                      <td className="px-3 py-2 text-right tabular-nums text-neutral-700">{p.creditPaise ? (p.creditPaise / 100).toLocaleString('en-IN') : ''}</td>
                      <td className="px-3 py-2">
                        <select
                          value={p.voucherType}
                          disabled={isSkipped}
                          onChange={(e) => setEdits((es) => ({ ...es, [p.lineId]: { counterLedgerId: p.counterLedgerId, voucherType: e.target.value as 'receipt' | 'payment' } }))}
                          className="h-7 px-1 text-12 border border-neutral-300 rounded bg-white w-full"
                        >
                          <option value="receipt">Receipt</option>
                          <option value="payment">Payment</option>
                        </select>
                      </td>
                      <td className="px-3 py-2">
                        <select
                          value={p.counterLedgerId}
                          disabled={isSkipped}
                          onChange={(e) => setEdits((es) => ({ ...es, [p.lineId]: { counterLedgerId: e.target.value, voucherType: p.voucherType } }))}
                          className="h-7 px-1 text-12 border border-neutral-300 rounded bg-white w-full"
                        >
                          <option value="">Choose the account…</option>
                          {ledgerOptions.filter((l) => !/\bsuspense\b/i.test(l.name)).map((l) => (
                            <option key={l.id} value={l.id}>{l.name}</option>
                          ))}
                        </select>
                      </td>
                      <td className="px-3 py-2">{sourceBadge(p.source)}</td>
                      <td className="px-3 py-2 text-right">
                        <input
                          type="checkbox"
                          checked={isSkipped}
                          onChange={(e) => setSkipped((s) => {
                            const next = new Set(s);
                            if (e.target.checked) next.add(p.lineId); else next.delete(p.lineId);
                            return next;
                          })}
                          aria-label="Skip this line"
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        <div className="px-5 py-3 border-t border-neutral-200 flex items-center justify-between">
          <div className="text-12 text-neutral-500">
            {proposals.length > 0 ? (
              <>Will post <strong>{toPost.length}</strong> voucher{toPost.length === 1 ? '' : 's'}
                {skipped.size ? ` · ${skipped.size} skipped` : ''}
                {unchosen ? ` · ${unchosen} waiting for an account` : ''}
              </>
            ) : null}
          </div>
          <div className="flex gap-2">
            <Button size="sm" variant="secondary" onClick={onClose}>Cancel</Button>
            <Button size="sm" variant="primary" onClick={() => commitM.mutate()} disabled={toPost.length === 0 || commitM.isPending}>
              {commitM.isPending ? 'Posting…' : `Confirm & post${toPost.length ? ` ${toPost.length}` : ''}`}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

function MatchCell({ companyId, ledgerId, line }: { companyId: string; ledgerId: string; line: StatementLine }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const suggestionsQ = useQuery({
    queryKey: ['tally.matchSuggestions', companyId, line.id],
    enabled: open,
    queryFn: () => bookkeepingAccountingApi.matchSuggestions(companyId, line.id),
  });
  const invalidate = async () => {
    await qc.invalidateQueries({ queryKey: ['tally.statementLines', companyId, ledgerId] });
    await qc.invalidateQueries({ queryKey: ['tally.bankBook', companyId, ledgerId] });
    await qc.invalidateQueries({ queryKey: ['tally.bankAccounts', companyId] });
  };
  const match = useMutation({
    mutationFn: (entryId: string) => bookkeepingAccountingApi.matchLine(companyId, line.id, entryId),
    onSuccess: async () => { await invalidate(); setOpen(false); toast.push('success', 'Matched.'); },
    onError: (e: ApiError) => toast.push('error', e.message),
  });
  const unmatch = useMutation({
    mutationFn: () => bookkeepingAccountingApi.unmatchLine(companyId, line.id),
    onSuccess: async () => { await invalidate(); toast.push('success', 'Unmatched.'); },
    onError: (e: ApiError) => toast.push('error', e.message),
  });

  if (line.status === 'matched') {
    return (
      <span className="inline-flex items-center gap-2">
        {line.matched_voucher_id ? (
          <Link to={`/companies/${companyId}/vouchers/${line.matched_voucher_id}`} className="text-12 text-emerald-700 hover:underline whitespace-nowrap">
            ✓ {line.matched_voucher_number}{line.matched_party_name ? ` · ${line.matched_party_name}` : ''}
          </Link>
        ) : <span className="text-12 text-emerald-700">✓ {line.matched_voucher_number}</span>}
        <button type="button" onClick={() => unmatch.mutate()} className="text-neutral-400 hover:text-danger" aria-label="Unmatch"><Unlink size={12} /></button>
      </span>
    );
  }
  return (
    <span className="relative inline-block">
      <span className="inline-flex items-center gap-2 whitespace-nowrap">
        <span className="text-11 text-amber-700">Not in books</span>
        <button type="button" onClick={() => setOpen((s) => !s)} className="text-12 text-gold hover:underline inline-flex items-center gap-1">
          <Link2 size={12} /> Match
        </button>
      </span>
      {open ? (
        <div className="absolute right-0 top-6 z-30 w-[320px] bg-white border border-neutral-200 rounded shadow-lg">
          {suggestionsQ.isLoading ? <div className="px-3 py-2 text-12 text-neutral-500">Looking for candidates…</div>
            : (suggestionsQ.data?.items.length ?? 0) === 0 ? (
              <div className="px-3 py-2 text-12 text-neutral-500">
                No posted entry on this account matches that amount within a week. Post the voucher first.
              </div>
            ) : suggestionsQ.data!.items.map((c) => (
              <button key={c.entry_id} type="button" onClick={() => match.mutate(c.entry_id)} className="w-full text-left px-3 py-2 hover:bg-neutral-50 border-b border-neutral-100 last:border-0">
                <div className="text-12 text-neutral-900">{c.voucher_number} · {c.date}</div>
                <div className="text-11 text-neutral-500">{c.party_name ?? c.narration ?? '—'} · {c.day_gap} day gap</div>
              </button>
            ))}
        </div>
      ) : null}
    </span>
  );
}

/** "Remark": say in a few words what the line was, and it is posted and closed at once. */
function RemarkCell({ companyId, line }: { companyId: string; line: StatementLine }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const save = useMutation({
    mutationFn: () => statementReadApi.remarkLine(companyId, line.id, text.trim()),
    onSuccess: async (r) => {
      if (r.matched) { setOpen(false); toast.push('success', `Closed with ${r.voucher}.`); }
      else toast.push('error', r.message ?? 'Not matched yet.');
      await qc.invalidateQueries();
    },
    onError: (e: ApiError) => toast.push('error', e.message),
  });
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} title="Say what this was for: it is added to the books and this line is closed." className="text-12 text-gold hover:underline inline-flex items-center gap-1 whitespace-nowrap">
        <Pencil size={12} /> Remark
      </button>
    );
  }
  return (
    <form className="inline-flex items-center gap-1" onSubmit={(e) => { e.preventDefault(); if (text.trim().length > 1 && !save.isPending) save.mutate(); }}>
      <input autoFocus value={text} maxLength={200} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false); }}
        placeholder="What for?" aria-label={`Remark for ${line.description}`} disabled={save.isPending} className="h-6 w-32 px-1.5 text-12 border border-neutral-300 rounded" />
      <button type="submit" disabled={text.trim().length < 2 || save.isPending} className="text-12 text-gold hover:underline disabled:opacity-50">{save.isPending ? 'Saving…' : 'Save'}</button>
      <button type="button" onClick={() => setOpen(false)} disabled={save.isPending} aria-label="Cancel remark" className="text-neutral-400 hover:text-danger"><X size={12} /></button>
    </form>
  );
}

function ReconcileTab({ companyId, ledgerId, to }: { companyId: string; ledgerId: string; to: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [statementDate, setStatementDate] = useState(to);
  const q = useQuery({
    queryKey: ['tally.reconciliation', companyId, ledgerId, statementDate],
    enabled: Boolean(ledgerId && statementDate),
    queryFn: () => bookkeepingAccountingApi.reconciliation(companyId, ledgerId, statementDate),
  });
  const historyQ = useQuery({
    queryKey: ['tally.reconciliations', companyId, ledgerId],
    queryFn: () => bookkeepingAccountingApi.listReconciliations(companyId, ledgerId),
  });
  const save = useMutation({
    mutationFn: () => bookkeepingAccountingApi.saveReconciliation(companyId, ledgerId, statementDate),
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['tally.reconciliations', companyId, ledgerId] }); toast.push('success', 'Reconciliation saved.'); },
    onError: (e: ApiError) => toast.push('error', e.message),
  });

  return (
    <div className="space-y-4">
      <Panel
        title="Reconciliation"
        actions={
          <div className="flex items-center gap-2">
            <input type="date" value={statementDate} onChange={(e) => setStatementDate(e.target.value)} className="h-7 px-1 text-12 border border-neutral-300 rounded" />
            <Button size="sm" variant="secondary" onClick={() => save.mutate()} disabled={save.isPending}>Save as evidence</Button>
          </div>
        }
      >
        {q.isLoading ? <div className="p-3 text-13 text-neutral-500">Loading…</div> : q.data ? (
          <>
            <div className="p-3 grid grid-cols-1 md:grid-cols-3 gap-3 text-13">
              <div><div className="text-11 text-neutral-500">Balance as per books</div><div className="text-14 font-semibold"><DrCr paise={q.data.book_balance_paise} /></div></div>
              <div><div className="text-11 text-neutral-500">Balance as per statement</div><div className="text-14 font-semibold">{q.data.statement_balance_paise == null ? '—' : <DrCr paise={q.data.statement_balance_paise} />}</div></div>
              <div>
                <div className="text-11 text-neutral-500">Difference</div>
                <div className={`text-14 font-semibold ${q.data.difference_paise === 0 ? 'text-emerald-700' : 'text-danger'}`}>
                  {q.data.difference_paise == null ? <span title={q.data.missing ?? ''}>Not known</span> : <Money paise={q.data.difference_paise} signed />}
                </div>
              </div>
            </div>
            <div className="px-3 pb-3 text-12 text-neutral-500">
              {q.data.matched_count} matched · {q.data.unmatched_book_count} book entries not on the statement · {q.data.unmatched_statement_count} statement lines not in the books.
            </div>
          </>
        ) : null}
      </Panel>

      {q.data && q.data.unmatched_book.length ? (
        <Panel title="In the books, not yet on the statement">
          <DataTable
            minWidth="620px" rows={q.data.unmatched_book} rowKey={(r) => r.entry_id}
            columns={[
              { key: 'date', label: 'Date', value: (r) => r.date },
              { key: 'voucher', label: 'Voucher', value: (r) => r.voucher_number },
              { key: 'particulars', label: 'Particulars', value: (r) => r.particulars },
              { key: 'in', label: 'Deposit', align: 'right', value: (r) => r.deposit_paise / 100, render: (r) => <Money paise={r.deposit_paise} /> },
              { key: 'out', label: 'Withdrawal', align: 'right', value: (r) => r.withdrawal_paise / 100, render: (r) => <Money paise={r.withdrawal_paise} /> },
            ]}
          />
        </Panel>
      ) : null}

      {q.data && q.data.unmatched_statement.length ? (
        <Panel title="On the statement, not yet in the books">
          <DataTable
            minWidth="620px" rows={q.data.unmatched_statement} rowKey={(r) => r.id}
            columns={[
              { key: 'date', label: 'Date', value: (r) => r.date },
              { key: 'desc', label: 'Description', value: (r) => r.description },
              { key: 'out', label: 'Withdrawal', align: 'right', value: (r) => r.debit_paise / 100, render: (r) => <Money paise={r.debit_paise} /> },
              { key: 'in', label: 'Deposit', align: 'right', value: (r) => r.credit_paise / 100, render: (r) => <Money paise={r.credit_paise} /> },
            ]}
          />
        </Panel>
      ) : null}

      <Panel title="Saved reconciliations">
        <DataTable
          minWidth="620px"
          rows={historyQ.data?.items ?? []}
          rowKey={(r) => r.id}
          columns={[
            { key: 'date', label: 'Statement date', value: (r) => r.statement_date },
            { key: 'book', label: 'Books', align: 'right', value: (r) => r.book_balance_paise / 100, render: (r) => <DrCr paise={r.book_balance_paise} /> },
            { key: 'stmt', label: 'Statement', align: 'right', value: (r) => r.statement_balance_paise / 100, render: (r) => <DrCr paise={r.statement_balance_paise} /> },
            { key: 'diff', label: 'Difference', align: 'right', value: (r) => r.difference_paise / 100, render: (r) => <Money paise={r.difference_paise} signed /> },
            { key: 'at', label: 'Saved', value: (r) => new Date(r.created_at).toLocaleString('en-IN') },
          ]}
          empty="No reconciliation has been saved for this account yet."
        />
      </Panel>
    </div>
  );
}

const rupees = (p: number | null) => (p == null || p === 0 ? '' : (p / 100).toFixed(2));
const cell = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** Read statement lines → the CSV this box imports. */
function linesToCsv(lines: StatementReadResult['lines']): string {
  return ['date,description,debit,credit,balance,ref', ...lines.map((l) =>
    [l.date, l.description, rupees(l.debit_paise), rupees(l.credit_paise), l.balance_paise == null ? '' : (l.balance_paise / 100).toFixed(2), l.ref_number ?? ''].map(cell).join(','))].join('\n');
}

/** Rows copied from Excel come tab-separated. */
function tabsToCsv(text: string): string {
  return text.replace(/\r\n?/g, '\n').split('\n').map((l) => l.split('\t').map((c) => cell(c.trim())).join(',')).join('\n');
}

function describeRead(r: StatementReadResult): string {
  const how = r.method === 'ai' ? 'read by the AI reader (scan / photo)' : r.method === 'pdf' ? 'read from the PDF' : 'read from the file\'s columns';
  const out = r.lines.reduce((s, l) => s + l.debit_paise, 0);
  const inn = r.lines.reduce((s, l) => s + l.credit_paise, 0);
  const head = [`${r.lines.length} line${r.lines.length === 1 ? '' : 's'} ${how}`, r.bank, r.account_last4 ? `a/c …${r.account_last4}` : null,
    r.from && r.to ? `${r.from} to ${r.to}` : null].filter(Boolean).join(' · ');
  const notes = [
    `Money out ₹${(out / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 })} · money in ₹${(inn / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`,
    r.balance_check === 'ok' ? 'Running balance checked: it adds up.' : r.balance_check === 'mismatch' ? 'Warning: the running balance does not add up. Check the lines before importing.' : null,
    r.skipped_rows ? `${r.skipped_rows} row${r.skipped_rows === 1 ? '' : 's'} could not be read and were left out.` : null,
    ...r.warnings,
  ].filter(Boolean);
  return [head, ...notes].join('\n');
}

function money(v: string): number {
  const n = Number(String(v).replace(/[₹,\s]/g, ''));
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

/** Accept YYYY-MM-DD and DD/MM/YYYY, the two shapes Indian banks export. */
function normaliseDate(v: string): string {
  const s = v.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const m = s.match(/^(\d{2})[/-](\d{2})[/-](\d{4})$/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : '';
}
