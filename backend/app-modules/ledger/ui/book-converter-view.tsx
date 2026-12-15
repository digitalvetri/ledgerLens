'use client';
import * as React from 'react';
import Link from 'next/link';
import { ChevronLeft, Copy, FileUp, RefreshCw, Save } from 'lucide-react';
import { Button, Card, Field, Input, PageHeader, Select } from '@ledgerlens/ui';
import { formatInr } from '@ledgerlens/core/money';
import { VOUCHER_COLUMNS } from './auditos-export';
import { saveConverted } from './save-converted';

type Result = {
  columns: { date: string; narration: string; party: string | null; head: string | null; debit: string | null; credit: string | null; amount: string | null; ref: string | null };
  source: 'columns' | 'pdf';
  lines: number;
  vouchers: number;
  ledgers: number;
  moneyInPaise: number;
  moneyOutPaise: number;
  from: string | null;
  to: string | null;
  warnings: string[];
  sample: string[][];
  ledgersCsv: string;
  vouchersCsv: string;
};

/**
 * Book converter: the customer's day book / bank book → the Books Ledgers + Vouchers files, for download.
 * Nothing is written here; import the files in Books → Import / Backup (ledgers first).
 */
export function BookConverterView() {
  const [file, setFile] = React.useState<File | null>(null);
  const [account, setAccount] = React.useState('');
  const [kind, setKind] = React.useState<'bank' | 'cash'>('bank');
  const [debitMeans, setDebitMeans] = React.useState<'out' | 'in'>('out');
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  const [res, setRes] = React.useState<Result | null>(null);
  const [drag, setDrag] = React.useState(false);
  const input = React.useRef<HTMLInputElement>(null);

  const convert = React.useCallback(async (f = file, means = debitMeans) => {
    if (!f) return setErr('Choose the day book or bank book file.');
    if (!account.trim()) return setErr('Enter the bank or cash ledger name (as in Books).');
    setBusy(true); setErr(null);
    try {
      const fd = new FormData();
      fd.set('file', f); fd.set('account', account); fd.set('kind', kind); fd.set('debitMeans', means);
      const r = await fetch('/api/book-converter', { method: 'POST', body: fd });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { setRes(null); setErr(j.error ?? 'Could not convert this file.'); return; }
      setRes(j as Result);
    } finally { setBusy(false); }
  }, [file, account, kind, debitMeans]);

  const pick = (f: File | undefined | null) => { if (f) { setFile(f); setRes(null); setErr(null); } };
  const flip = () => { const m = debitMeans === 'out' ? 'in' : 'out'; setDebitMeans(m); void convert(file, m); };
  const base = (file?.name ?? 'book').replace(/\.[^.]+$/, '');
  const rs = (p: number) => formatInr(p);

  const [saving, setSaving] = React.useState(false);
  const [saved, setSaved] = React.useState<string | null>(null);
  const save = async (name: string, csv: string) => {
    setSaving(true); setSaved(null); setErr(null);
    try { await saveConverted('book-day-book', [{ name, blob: new Blob([csv], { type: 'text/csv' }) }]); setSaved(name); }
    catch (e) { setErr((e as Error).message); } finally { setSaving(false); }
  };
  // Both files go to the Books import page, the same way as the Ledger page's "Copy to Books" (data-entry/ui-auditos/lib/books-handoff).
  // This book belongs to no client here, so Books opens its company list: the company chosen opens at Import, filled in. Nothing is imported by this.
  const sendToBooks = () => {
    if (!res) return;
    try {
      localStorage.setItem('ll.books-import-handoff', JSON.stringify({ clientId: '', clientName: base, ledgers: res.ledgersCsv, vouchers: res.vouchersCsv, at: Date.now() }));
    } catch {
      return setErr('This file is too large to copy to Books. Save the two files instead.');
    }
    window.location.href = '/auditos-books/companies';
  };

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-5">
      <div className="flex flex-col gap-2">
        <Link href="/book-converter" className="inline-flex w-fit items-center gap-1 text-[13px] text-text-3 hover:text-text">
          <ChevronLeft size={14} /> Book converter
        </Link>
        <PageHeader title="Day book / bank book" meta="Customer's day book / bank book → the Ledgers and Vouchers files for Books → Import / Backup. Nothing is saved here." />
      </div>

      <Card className="flex flex-col gap-4 p-5">
        <div
          role="button" tabIndex={0}
          onClick={() => input.current?.click()}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') input.current?.click(); }}
          onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => { e.preventDefault(); setDrag(false); pick(e.dataTransfer.files[0]); }}
          className={`flex cursor-pointer flex-col items-center gap-2 rounded-lg border-2 border-dashed px-4 py-8 text-center text-[13px] ${drag ? 'border-accent bg-surface-2' : 'border-line text-text-3'}`}
        >
          <FileUp size={22} />
          {file ? <span className="font-medium text-text">{file.name}</span> : <span>Choose file, or drag the day book / bank book here</span>}
          <span className="text-[12px] text-text-3">Excel (.xlsx), CSV, or the bank&apos;s PDF statement · any column layout</span>
          <input ref={input} type="file" hidden accept=".xlsx,.csv,.txt,.pdf" onChange={(e) => pick(e.target.files?.[0])} />
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Bank / cash ledger name" hint="Exactly as in Books, e.g. City Union Bank XX1234">
            <Input value={account} onChange={(e) => setAccount(e.target.value)} placeholder="City Union Bank XX1234" />
          </Field>
          <Field label="This book is for">
            <Select value={kind} onChange={(e) => setKind(e.target.value as 'bank' | 'cash')}>
              <option value="bank">A bank account</option>
              <option value="cash">Cash</option>
            </Select>
          </Field>
          <Field label="Debit column means" hint="Bank statements: money out. Cash books: money in.">
            <Select value={debitMeans} onChange={(e) => setDebitMeans(e.target.value as 'out' | 'in')}>
              <option value="out">Money out (bank-statement style)</option>
              <option value="in">Money in (cash-book style)</option>
            </Select>
          </Field>
        </div>
        <div className="flex items-center gap-3">
          <Button variant="accent" loading={busy} onClick={() => void convert()}>Convert</Button>
          {err ? <span className="text-[13px] text-bad">{err}</span> : null}
        </div>
      </Card>

      {res ? (
        <Card className="flex flex-col gap-4 p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="text-[13px] text-text-2">
              <div className="text-[15px] font-semibold text-text">{res.vouchers} vouchers · {res.ledgers} ledgers</div>
              {res.from} to {res.to} · money in <b>{rs(res.moneyInPaise)}</b> · money out <b>{rs(res.moneyOutPaise)}</b>
              <div className="mt-1 text-[12px] text-text-3">
                {res.source === 'pdf' ? 'Read from the PDF statement.' : <>Columns used: date “{res.columns.date}”{res.columns.debit ? `, debit “${res.columns.debit}”` : ''}{res.columns.credit ? `, credit “${res.columns.credit}”` : ''}{res.columns.amount ? `, amount “${res.columns.amount}”` : ''}{res.columns.party ? `, party “${res.columns.party}”` : ''}{res.columns.head ? `, ledger “${res.columns.head}”` : ''}{res.columns.narration ? `, narration “${res.columns.narration}”` : ''}.</>}
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="accent" size="sm" onClick={sendToBooks}><Copy size={14} /> Copy to Books</Button>
              <Button variant="secondary" size="sm" disabled={saving} onClick={() => void save(`${base}-ledgers.csv`, res.ledgersCsv)}><Save size={14} /> 1. Ledgers file</Button>
              <Button variant="secondary" size="sm" disabled={saving} onClick={() => void save(`${base}-vouchers.csv`, res.vouchersCsv)}><Save size={14} /> 2. Vouchers file</Button>
            </div>
          </div>

          {res.warnings.length ? (
            <ul className="list-disc pl-5 text-[13px] text-warn">{res.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
          ) : null}

          {res.source === 'columns' ? (
            <div className="flex items-center gap-2 text-[13px] text-text-2">
              Money in and out the wrong way round?
              <Button variant="ghost" size="sm" onClick={flip} loading={busy}><RefreshCw size={13} /> Flip debit / credit</Button>
            </div>
          ) : null}

          <div className="overflow-x-auto">
            <table className="w-full text-[12px]">
              <thead><tr className="text-left text-text-3">{VOUCHER_COLUMNS.filter((c) => c !== 'voucher_number').map((c) => <th key={c} className="px-2 py-1.5 font-medium">{c}</th>)}</tr></thead>
              <tbody>
                {res.sample.map((r, i) => (
                  <tr key={i} className={i % 4 < 2 ? '' : 'bg-surface-2'}>
                    {r.filter((_, j) => VOUCHER_COLUMNS[j] !== 'voucher_number').map((v, j) => <td key={j} className="max-w-[260px] truncate px-2 py-1" title={v}>{v}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
            {res.vouchers > 10 ? <div className="px-2 pt-2 text-[12px] text-text-3">First 10 vouchers shown; the file has all {res.vouchers}.</div> : null}
          </div>

          {saved ? <div className="text-[13px] text-success">{saved} is saved. <Link href="/book-converter/documents" className="font-medium underline">Open Documents</Link></div> : null}
          <div className="text-[13px] text-text-2">
            Next: click <b>Copy to Books</b> and choose the company: its <b>Import / Backup</b> opens with both files filled in. Or save them in Documents, and paste them there. Validate and import the <b>Ledgers</b> file first, then <b>Vouchers (one row per line)</b>. Ones already in the books are skipped.
          </div>
        </Card>
      ) : null}
    </div>
  );
}
