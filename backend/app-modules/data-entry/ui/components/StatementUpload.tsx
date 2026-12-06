import { useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, FileUp } from 'lucide-react';
import { Button } from './Button';
import { useToast } from './Toast';
import {
  bookkeepingAccountingApi, dataEntryStatementApi, openingNote,
  type AutoMatchResult, type StatementReadResult,
} from '../lib/bookkeeping';
import type { ApiError } from '../lib/api';
import { Money, Panel } from '../ui';

/**
 * Upload the bank's own statement file (LedgerLens addition): Excel, CSV, the net-banking PDF, or a scan / photo.
 * LedgerLens reads it (no CSV conversion, no renaming headings), shows what it read, and on Import adds the lines
 * and matches them to the vouchers already in the books where there is no doubt. Nothing posts a voucher.
 */
const METHOD: Record<StatementReadResult['method'], string> = {
  columns: 'Read from the file’s columns',
  pdf: 'Read from the net-banking PDF',
  ai: 'Read by the AI reader (scan / photo)',
};

export function StatementUpload({ companyId, ledgerId, onMatched }: { companyId: string; ledgerId: string; onMatched: (r: AutoMatchResult) => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [password, setPassword] = useState('');
  const [needsPassword, setNeedsPassword] = useState(false);
  const [preview, setPreview] = useState<StatementReadResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const reset = () => { setFile(null); setPreview(null); setPassword(''); setNeedsPassword(false); setErr(null); if (input.current) input.current.value = ''; };

  const read = useMutation({
    mutationFn: (f: File) => dataEntryStatementApi.read(companyId, ledgerId, f, password || undefined),
    onSuccess: (r) => { setPreview(r); setErr(null); setNeedsPassword(false); },
    onError: (e: ApiError) => {
      setPreview(null);
      if (e.code === 'needs_password' || e.code === 'wrong_password') setNeedsPassword(true);
      setErr(e.message);
    },
  });

  const commit = useMutation({
    mutationFn: async () => {
      const imported = await bookkeepingAccountingApi.importStatement(companyId, ledgerId, preview!.lines);
      const matched = await dataEntryStatementApi.autoMatch(companyId, ledgerId);
      return { imported, matched };
    },
    onSuccess: async ({ imported, matched }) => {
      await qc.invalidateQueries({ queryKey: ['tally.statementLines', companyId, ledgerId] });
      await qc.invalidateQueries({ queryKey: ['tally.bankAccounts', companyId] });
      await qc.invalidateQueries({ queryKey: ['tally.bankBook', companyId] });
      await qc.invalidateQueries({ queryKey: ['tally.reconciliation', companyId] });
      toast.push('success', `${imported.imported} line${imported.imported === 1 ? '' : 's'} imported${imported.duplicates_skipped ? `, ${imported.duplicates_skipped} already there` : ''} · ${matched.matched} matched automatically.${openingNote(imported.opening)}`);
      onMatched({ ...matched, imported: imported.imported, already_there: imported.duplicates_skipped });
      reset();
    },
    onError: (e: ApiError) => setErr(e.message),
  });

  const pick = (f: File | null) => {
    setFile(f); setPreview(null); setErr(null); setNeedsPassword(false); setPassword('');
    if (f) read.mutate(f);
  };

  const totals = preview
    ? preview.lines.reduce((t, l) => ({ out: t.out + l.debit_paise, in: t.in + l.credit_paise }), { out: 0, in: 0 })
    : null;

  return (
    <Panel title="Upload the bank statement">
      <div className="p-3 space-y-3" data-testid="statement-upload">
        <p className="text-12 text-neutral-500">
          Upload the file exactly as the bank gave it — Excel (.xlsx), CSV, the PDF from net banking, or a scan / photo.
          LedgerLens reads it, shows you what it found, and after you import, matches each line to its voucher where there is no doubt.
        </p>
        <label
          onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => { e.preventDefault(); setDragging(false); pick(e.dataTransfer.files?.[0] ?? null); }}
          className={`flex flex-col sm:flex-row items-center justify-center gap-3 rounded border-2 border-dashed px-4 py-5 cursor-pointer text-center transition-colors ${dragging ? 'border-gold bg-neutral-50' : 'border-neutral-300 hover:border-gold hover:bg-neutral-50'}`}
          data-testid="statement-drop"
        >
          <input
            ref={input}
            type="file"
            accept=".xlsx,.csv,.txt,.pdf,.png,.jpg,.jpeg,.webp,application/pdf,image/*"
            onChange={(e) => { const f = e.target.files?.[0] ?? null; e.target.value = ''; pick(f); }}
            className="sr-only"
            data-testid="statement-file"
          />
          <span className="inline-flex items-center gap-1.5 h-9 px-4 rounded bg-[var(--hero-btn)] text-[var(--hero-btn-fg)] text-13 font-medium">
            <FileUp size={15} strokeWidth={1.75} /> Choose file
          </span>
          <span className="text-13 text-neutral-600">
            {read.isPending ? `Reading ${file?.name ?? ''}…` : file ? <>Selected: <strong className="text-neutral-900">{file.name}</strong> — choose again to change</> : 'or drag the statement here (Excel, CSV, PDF or photo)'}
          </span>
        </label>

        {needsPassword && file ? (
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="password" value={password} onChange={(e) => setPassword(e.target.value)}
              placeholder="PDF password" autoComplete="off"
              className="h-8 px-2 text-13 border border-neutral-300 rounded bg-white focus:outline-none focus:border-gold"
              data-testid="statement-password"
            />
            <Button size="sm" variant="secondary" disabled={!password || read.isPending} onClick={() => read.mutate(file)}>Open</Button>
          </div>
        ) : null}

        {err ? <div className="text-12 text-danger" data-testid="statement-error">{err}</div> : null}

        {preview && totals ? (
          <div className="border border-neutral-200 rounded" data-testid="statement-preview">
            <div className="px-3 py-2 border-b border-neutral-100 flex flex-wrap gap-x-5 gap-y-1 text-12">
              <span className="text-neutral-900 font-medium">{preview.lines.length} lines</span>
              <span className="text-neutral-600">{preview.from} to {preview.to}</span>
              {preview.bank ? <span className="text-neutral-600">{preview.bank}{preview.account_last4 ? ` · XX${preview.account_last4}` : ''}</span> : null}
              <span className="text-neutral-600">Out <Money paise={totals.out} /> · In <Money paise={totals.in} /></span>
              {preview.closing_paise != null ? <span className="text-neutral-600">Closing balance <Money paise={preview.closing_paise} /></span> : null}
              <span className="text-neutral-500">{METHOD[preview.method]}</span>
              {preview.balance_check === 'ok' ? (
                <span className="inline-flex items-center gap-1 text-emerald-700"><CheckCircle2 size={13} /> Running balance checks out</span>
              ) : null}
            </div>
            {preview.warnings.length ? (
              <ul className="px-3 py-2 space-y-1 border-b border-neutral-100">
                {preview.warnings.map((w) => (
                  <li key={w} className="flex items-start gap-1.5 text-12 text-amber-800">
                    <AlertTriangle size={13} className="mt-0.5 flex-shrink-0" /> {w}
                  </li>
                ))}
              </ul>
            ) : null}
            <div className="max-h-[260px] overflow-auto">
              <table className="w-full text-12">
                <thead className="sticky top-0 bg-white">
                  <tr className="text-left text-11 text-neutral-500 border-b border-neutral-100">
                    <th className="px-3 py-1.5 font-normal">DATE</th>
                    <th className="px-3 py-1.5 font-normal">DESCRIPTION</th>
                    <th className="px-3 py-1.5 font-normal text-right">WITHDRAWAL</th>
                    <th className="px-3 py-1.5 font-normal text-right">DEPOSIT</th>
                    <th className="px-3 py-1.5 font-normal text-right">BALANCE</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.lines.map((l, i) => (
                    <tr key={i} className="border-t border-neutral-100">
                      <td className="px-3 py-1 whitespace-nowrap">{l.date}</td>
                      <td className="px-3 py-1">{l.description}</td>
                      <td className="px-3 py-1 text-right">{l.debit_paise ? <Money paise={l.debit_paise} /> : ''}</td>
                      <td className="px-3 py-1 text-right">{l.credit_paise ? <Money paise={l.credit_paise} /> : ''}</td>
                      <td className="px-3 py-1 text-right">{l.balance_paise != null ? <Money paise={l.balance_paise} /> : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="px-3 py-2 border-t border-neutral-100 flex gap-2">
              <Button size="sm" variant="primary" disabled={commit.isPending} onClick={() => { setErr(null); commit.mutate(); }} data-testid="statement-import">
                <FileUp size={13} className="mr-1" /> {commit.isPending ? 'Importing…' : `Import ${preview.lines.length} lines and match`}
              </Button>
              <Button size="sm" variant="secondary" disabled={commit.isPending} onClick={reset}>Cancel</Button>
            </div>
          </div>
        ) : null}
      </div>
    </Panel>
  );
}

/** What the automatic matcher did, and what is left for a person. */
export function AutoMatchSummary({ r, onClose }: { r: AutoMatchResult; onClose: () => void }) {
  // Fixed dark-on-light colours: the theme's neutral shades flip in dark mode, which would vanish on this light box.
  return (
    <div className="border border-emerald-200 bg-emerald-50 rounded px-3 py-2 text-12 text-emerald-950 flex flex-wrap items-center gap-x-4 gap-y-1" data-testid="automatch-summary">
      {r.imported === 0 && r.already_there ? (
        <span className="w-full font-medium text-amber-800" data-testid="automatch-nothing-new">
          Nothing new: all {r.already_there} lines of this file were already imported. Did you mean to choose another month?
        </span>
      ) : r.imported != null ? (
        <span className="w-full">{r.imported} new line{r.imported === 1 ? '' : 's'} imported{r.already_there ? ` · ${r.already_there} already there, skipped` : ''}.</span>
      ) : null}
      <span className="font-medium text-emerald-800">{r.matched} matched automatically</span>
      {r.matched ? <span className="text-emerald-900">({r.matched_by_reference} by UTR / reference, {r.matched_by_amount} by amount and date)</span> : null}
      <span>{r.needs_choice} need you to pick the voucher — click <strong>Match</strong></span>
      <span>{r.not_in_books} not in the books yet — use <strong>Auto-categorize</strong> or make a voucher</span>
      <button type="button" onClick={onClose} className="ml-auto text-emerald-800 hover:underline">Close</button>
    </div>
  );
}
