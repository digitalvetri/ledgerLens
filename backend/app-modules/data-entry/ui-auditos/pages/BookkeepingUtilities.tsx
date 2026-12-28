import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Upload, Database, ShieldCheck } from 'lucide-react';
import { Button } from '../components/Button';
import { useToast } from '../components/Toast';
import { bookkeepingAccountingApi, INVENTORY_ENABLED, type ImportPreview } from '../lib/bookkeeping';
import { DataTable, Panel, Loading, ReportHeader, parseCsv, usePeriod } from '../ui';
import type { ApiError } from '../lib/api';
import { takeHandoff } from '../lib/books-handoff';

/**
 * /utilities — import, export, backup and restore.
 *
 * Import is two-phase on purpose: validate first, see exactly what would
 * happen, then commit. A file with a bad row imports nothing unless you
 * explicitly choose to skip the bad rows.
 *
 * Restore always creates a NEW company. There is no in-place overwrite in
 * this UI, so a restore can never silently destroy live books.
 */
const ENTITIES = [
  { key: 'ledgers', label: 'Ledgers', columns: 'name, under, opening_balance, dr_cr, gstin, pan, state' },
  { key: 'groups', label: 'Groups', columns: 'name, under, nature' },
  { key: 'stock_items', label: 'Stock items', columns: 'name, unit, hsn_code, gst_rate_pct, opening_qty, opening_rate' },
  { key: 'opening_balances', label: 'Opening balances', columns: 'ledger, amount, dr_cr' },
  { key: 'vouchers', label: 'Vouchers (one row per line)', columns: 'voucher_key, voucher_type, date, voucher_number, ledger, dr_cr, amount, narration' },
];

/** Column names in a pasted CSV's header row, lower-cased. */
const headerOf = (text: string) => (text.split(/\r?\n/, 1)[0] ?? '').split(',').map((c) => c.trim().replace(/^"|"$/g, '').toLowerCase());
/** The import section whose columns a pasted header starts with (the ledger page's files carry extra columns at the end). */
function entityOfHeader(text: string): string | null {
  const head = headerOf(text);
  const fit = ENTITIES.filter((e) => (INVENTORY_ENABLED || e.key !== 'stock_items') && e.columns.split(',').map((c) => c.trim()).every((c, i) => head[i] === c));
  fit.sort((a, b) => b.columns.length - a.columns.length);
  return fit[0]?.key ?? null;
}
/**
 * The Vouchers box's lines on the income ledgers of a Ledgers file: they say who paid, so the import can tell a customer
 * from an income. Only the needed columns go; too many lines to send = none (the file's own groups are then kept).
 */
function payerLines(section: string, ledgersText: string, vouchersText: string): Record<string, unknown>[] | undefined {
  if (section !== 'ledgers' || !vouchersText.trim()) return undefined;
  const names = new Set(parseCsv(ledgersText).rows.filter((r) => (r.under ?? r.group ?? '').toLowerCase() === 'indirect incomes').map((r) => (r.name ?? '').toLowerCase()));
  if (!names.size) return undefined;
  const lines = parseCsv(vouchersText).rows
    .filter((r) => names.has((r.ledger ?? '').toLowerCase()))
    .map((r) => ({ ledger: r.ledger, voucher_type: r.voucher_type, dr_cr: r.dr_cr, narration: r.narration }));
  return lines.length <= 20_000 ? lines : undefined;
}
const draftKey = (companyId: string) => `ll.books-import-drafts.${companyId}`;
function loadDrafts(companyId: string): Record<string, string> {
  try { return JSON.parse(localStorage.getItem(draftKey(companyId)) ?? '{}') as Record<string, string>; } catch { return {}; }
}

export function BookkeepingUtilities() {
  const { companyId = '' } = useParams();
  const { from, to } = usePeriod();
  const qc = useQueryClient();
  const toast = useToast();
  const [entity, setEntity] = useState('ledgers');
  // Each section keeps its own pasted text, saved per company, so pasting vouchers never wipes the ledgers you pasted
  // earlier, and leaving the page (to copy the next file) loses nothing.
  const [draftState, setDraftState] = useState(() => ({ companyId, drafts: loadDrafts(companyId) }));
  const drafts = draftState.companyId === companyId ? draftState.drafts : loadDrafts(companyId);
  useEffect(() => {
    if (draftState.companyId !== companyId) setDraftState({ companyId, drafts: loadDrafts(companyId) });
  }, [companyId, draftState.companyId]);
  const setDrafts = (update: (d: Record<string, string>) => Record<string, string>) => {
    const next = update(drafts);
    try { localStorage.setItem(draftKey(companyId), JSON.stringify(next)); } catch { /* storage full or blocked: drafts stay in memory */ }
    setDraftState({ companyId, drafts: next });
  };
  // Files sent from the Ledger page ("Copy to Books"): fill the Ledgers and Vouchers boxes, start on Ledgers.
  useEffect(() => {
    const h = takeHandoff();
    if (!h) return;
    setDrafts((d) => ({ ...d, ledgers: h.ledgers, vouchers: h.vouchers }));
    setEntity('ledgers'); setPreview(null); setErr(null);
    toast.push('success', `${h.clientName}: ledgers and vouchers are filled in. Validate and import Ledgers first, then Vouchers.`);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the page opens
  }, []);
  const csv = drafts[entity] ?? '';
  const setCsv = (v: string) => setDrafts((d) => ({ ...d, [entity]: v }));
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [failures, setFailures] = useState<{ voucher_key: string; message: string }[]>([]);
  const [restoreName, setRestoreName] = useState('');

  const backupsQ = useQuery({ queryKey: ['tally.backups', companyId], queryFn: () => bookkeepingAccountingApi.listBackups(companyId) });

  const rowsOf = () => parseCsv(csv).rows as unknown as Record<string, unknown>[];

  const validate = useMutation({
    mutationFn: () => bookkeepingAccountingApi.validateImport(companyId, entity, rowsOf(), payerLines(entity, csv, drafts.vouchers ?? '')),
    onSuccess: (p) => { setPreview(p); setErr(null); setFailures([]); },
    onError: (e: ApiError) => setErr(e.message),
  });
  const commit = useMutation({
    mutationFn: (v: { skipInvalid: boolean; section: string; text: string }) => bookkeepingAccountingApi.commitImport(companyId, v.section, parseCsv(v.text).rows as unknown as Record<string, unknown>[], v.skipInvalid, payerLines(v.section, v.text, drafts.vouchers ?? '')),
    onSuccess: async (r, v) => {
      await qc.invalidateQueries({ queryKey: ['tally.ledgers', companyId] });
      await qc.invalidateQueries({ queryKey: ['tally.vouchers', companyId] });
      await qc.invalidateQueries({ queryKey: ['tally.fys', companyId] });
      setFailures((r.failures as typeof failures | undefined) ?? []);
      const n = (k: string) => Number((r as Record<string, unknown>)[k] ?? 0);
      const parts = [
        n('posted') ? `${n('posted')} voucher${n('posted') === 1 ? '' : 's'} posted` : '',
        n('created') ? `${n('created')} created` : '',
        n('updated') ? `${n('updated')} updated` : '',
        n('skipped_existing') ? `${n('skipped_existing')} already in the books (skipped)` : '',
        n('skipped') ? `${n('skipped')} already there (skipped)` : '',
        n('failed') ? `${n('failed')} failed` : '',
      ].filter(Boolean);
      toast.push(n('failed') ? 'error' : 'success', `Import finished: ${parts.join(' · ') || 'nothing new to import'}.`);
      setPreview(null);
      // All of it is in the books: its box is emptied. Rows that failed or were left out as invalid stay, to be corrected.
      if (!n('failed') && !v.skipInvalid) setDrafts((d) => (d[v.section] === v.text ? { ...d, [v.section]: '' } : d));
      // Ledgers done and vouchers waiting: move on to them.
      if (v.section === 'ledgers' && !n('failed') && (drafts.vouchers ?? '').trim()) setEntity('vouchers');
    },
    onError: (e: ApiError) => setErr(e.message),
  });
  const backup = useMutation({
    mutationFn: () => bookkeepingAccountingApi.createBackup(companyId),
    onSuccess: async (b) => { await qc.invalidateQueries({ queryKey: ['tally.backups', companyId] }); toast.push('success', `Backup created — ${b.voucher_count} vouchers, ${(b.size_bytes / 1024).toFixed(0)} KB.`); },
    onError: (e: ApiError) => toast.push('error', e.message),
  });
  const restore = useMutation({
    mutationFn: (backupId: string) => bookkeepingAccountingApi.restoreBackup(companyId, backupId, restoreName.trim()),
    onSuccess: (r) => toast.push('success', `Restored into "${r.restored_company_name}" — ${r.vouchers_restored} vouchers.`),
    onError: (e: ApiError) => toast.push('error', e.message),
  });

  const active = ENTITIES.find((e) => e.key === entity)!;

  return (
    <div data-testid="tally-utilities">
      <ReportHeader title="Import, export &amp; backup" subtitle="Nothing here writes until you have seen what it would do." />

      <Panel title="Import" className="mb-4">
        <div className="p-3 space-y-3">
          <div className="flex flex-wrap gap-2">
            {ENTITIES.filter((e) => INVENTORY_ENABLED || e.key !== 'stock_items').map((e) => (
              <button key={e.key} type="button" onClick={() => { setEntity(e.key); setPreview(null); setFailures([]); }}
                className={`h-8 px-3 text-12 rounded border ${entity === e.key ? 'bg-neutral-100 border-neutral-300 font-medium' : 'bg-white border-neutral-200 hover:bg-neutral-50'}`}>
                {e.label}
              </button>
            ))}
          </div>
          <p className="text-12 text-neutral-500">Expected columns: <code className="text-11">{active.columns}</code></p>
          <textarea
            value={csv}
            onChange={(e) => {
              const v = e.target.value;
              setPreview(null); setErr(null); setFailures([]);
              // A pasted file whose header belongs to another section goes there, leaving this section's text as it was.
              const fits = entityOfHeader(v);
              if (fits && fits !== entity && entityOfHeader(csv) !== fits) {
                setDrafts((d) => ({ ...d, [fits]: v }));
                setEntity(fits);
                return;
              }
              setCsv(v);
            }}
            rows={6}
            placeholder="Paste CSV including the header row"
            className="w-full px-2 py-1 text-12 font-mono border border-neutral-300 rounded focus:outline-none focus:border-gold"
          />
          {err ? <div className="text-12 text-danger">{err}</div> : null}
          <div className="flex gap-2">
            <Button size="sm" variant="secondary" onClick={() => validate.mutate()} disabled={!csv.trim() || validate.isPending}>
              {validate.isPending ? 'Checking…' : 'Validate'}
            </Button>
            <Button size="sm" variant="primary" onClick={() => commit.mutate({ skipInvalid: false, section: entity, text: csv })} disabled={!preview || preview.invalid_rows > 0 || commit.isPending}>
              <Upload size={13} className="mr-1" /> Import {preview ? `${preview.valid_rows} row(s)` : ''}
            </Button>
            {csv ? (
              <Button size="sm" variant="secondary" onClick={() => { setCsv(''); setPreview(null); setErr(null); setFailures([]); }}>
                Clear
              </Button>
            ) : null}
            {preview && preview.invalid_rows > 0 ? (
              <Button size="sm" variant="secondary" onClick={() => commit.mutate({ skipInvalid: true, section: entity, text: csv })} disabled={commit.isPending}>
                Import the {preview.valid_rows} valid rows only
              </Button>
            ) : null}
          </div>

          {failures.length ? (
            <ul className="border border-neutral-200 rounded max-h-[220px] overflow-y-auto divide-y divide-neutral-100">
              {failures.map((f, i) => (
                <li key={i} className="px-3 py-1.5 text-12 flex gap-2">
                  <span className="text-danger">{f.voucher_key}</span>
                  <span className="text-neutral-700">{f.message}</span>
                </li>
              ))}
            </ul>
          ) : null}

          {preview ? (
            <div className="border border-neutral-200 rounded">
              <div className="px-3 py-2 border-b border-neutral-100 text-12 flex flex-wrap gap-4">
                <span>{preview.total_rows} rows</span>
                <span className="text-emerald-700">{preview.valid_rows} valid</span>
                <span className={preview.invalid_rows ? 'text-danger' : 'text-neutral-500'}>{preview.invalid_rows} invalid</span>
                <span className="text-amber-700">{preview.duplicate_rows} duplicate</span>
              </div>
              {preview.issues.length ? (
                <ul className="max-h-[220px] overflow-y-auto divide-y divide-neutral-100">
                  {preview.issues.map((i, n) => (
                    <li key={n} className="px-3 py-1.5 text-12 flex gap-2">
                      <span className={i.severity === 'error' ? 'text-danger' : 'text-amber-700'}>row {i.row + 2}</span>
                      <span className="text-neutral-700">{i.message}</span>
                    </li>
                  ))}
                </ul>
              ) : <div className="px-3 py-2 text-12 text-emerald-700">No issues found.</div>}
            </div>
          ) : null}
        </div>
      </Panel>

      <Panel title="Export" className="mb-4">
        <div className="p-3 flex flex-wrap gap-2">
          <a href={bookkeepingAccountingApi.exportJsonUrl(companyId)} target="_blank" rel="noreferrer"
            className="h-8 px-3 inline-flex items-center gap-1 text-12 border border-neutral-300 rounded bg-white hover:bg-neutral-50">
            <Download size={13} /> Company JSON (masters + vouchers)
          </a>
          <a href={bookkeepingAccountingApi.exportXmlUrl(companyId, { from, to })} target="_blank" rel="noreferrer"
            className="h-8 px-3 inline-flex items-center gap-1 text-12 border border-neutral-300 rounded bg-white hover:bg-neutral-50">
            <Download size={13} /> Voucher XML ({from} to {to})
          </a>
          <span className="text-11 text-neutral-500 self-center">Every report screen also exports CSV and prints.</span>
        </div>
      </Panel>

      <Panel
        title="Backup &amp; restore"
        actions={<Button size="sm" variant="secondary" onClick={() => backup.mutate()} disabled={backup.isPending}><Database size={13} className="mr-1" /> Back up now</Button>}
      >
        <div className="p-3">
          <label className="block mb-3">
            <span className="block text-12 font-medium text-neutral-700 mb-1">Name for a restored company</span>
            <input value={restoreName} onChange={(e) => setRestoreName(e.target.value)} placeholder="e.g. Kovai Tech Traders (restored)"
              className="h-9 w-full max-w-[420px] px-2 text-13 border border-neutral-300 rounded focus:outline-none focus:border-gold" />
            <span className="block text-11 text-neutral-500 mt-1">
              <ShieldCheck size={11} className="inline mr-1" />
              Restoring always creates a new company. The books you are looking at are never overwritten.
            </span>
          </label>
        </div>
        {backupsQ.isLoading ? <Loading /> : (
          <DataTable
            minWidth="620px" rows={backupsQ.data?.items ?? []} rowKey={(b) => b.id}
            columns={[
              { key: 'label', label: 'Backup', value: (b) => b.label },
              { key: 'vouchers', label: 'Vouchers', align: 'right', value: (b) => b.voucher_count },
              { key: 'ledgers', label: 'Ledgers', align: 'right', value: (b) => b.ledger_count },
              { key: 'size', label: 'Size', align: 'right', value: (b) => `${(b.size_bytes / 1024).toFixed(0)} KB` },
              { key: 'at', label: 'Created', value: (b) => new Date(b.created_at).toLocaleString('en-IN') },
              {
                key: 'actions', label: '', value: () => '',
                render: (b) => (
                  <span className="flex gap-2 justify-end">
                    <a href={bookkeepingAccountingApi.backupDownloadUrl(companyId, b.id)} target="_blank" rel="noreferrer" className="text-12 text-gold hover:underline">Download</a>
                    <button type="button" disabled={!restoreName.trim() || restore.isPending} onClick={() => restore.mutate(b.id)}
                      className="text-12 text-gold hover:underline disabled:text-neutral-300 disabled:no-underline">Restore</button>
                  </span>
                ),
              },
            ]}
            empty="No backups yet."
          />
        )}
      </Panel>
    </div>
  );
}
