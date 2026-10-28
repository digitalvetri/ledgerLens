'use client';
import * as React from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Upload } from 'lucide-react';
import { Amount, Badge, Button, Card, Dialog, EmptyState, Field, Input, Select, Stat, Tabs, Utr, useToast } from '@ledgerlens/ui';
import { useLive } from '@/components/shell/live';
import { PeriodSelect } from '@/components/common/period-select';
import { istDate, istShortDate } from '@/components/txn/format';
import { api } from '@/lib/fetch';

type Txn = { id: string; shortId: string; amountPaise: number | null; utr: string | null; txnAt: string | null; direction: string; payee: string | null; payer: string | null; reconState: string; reconConfidence: string | null; bankLineId: string | null; reconNote: string | null };
type Line = { id: string; postedAt: string; narration: string; debitPaise: number; creditPaise: number; utr: string | null; matchState: string; transactionId: string | null };

export function ReconView(p: { clients: { id: string; name: string }[]; clientId: string | null; period: string; current: string; statements: number; openUpload: boolean; canReconcile: boolean; txns: Txn[]; lines: Line[] }) {
  const router = useRouter();
  const path = usePathname();
  const params = useSearchParams();
  const toast = useToast();
  const [tab, setTab] = React.useState('not_in_bank');
  const [upload, setUpload] = React.useState(p.openUpload);
  const [accepting, setAccepting] = React.useState<Txn | null>(null);
  useLive((e) => {
    if (e.type === 'recon') {
      toast({ text: 'Reconciliation finished' });
      router.refresh();
    }
  });

  const byUtr = p.txns.filter((t) => t.reconState === 'matched' && t.reconConfidence === 'high');
  const byAmt = p.txns.filter((t) => t.reconState === 'matched' && t.reconConfidence === 'medium');
  const notInBank = p.txns.filter((t) => t.reconState === 'unmatched');
  const manual = p.txns.filter((t) => t.reconState === 'manually_matched');
  const noShot = p.lines.filter((l) => l.matchState === 'unmatched');
  const linesById = new Map(p.lines.map((l) => [l.id, l]));

  async function act(body: Record<string, unknown>) {
    try {
      await api('/api/recon/action', { json: body });
      router.refresh();
    } catch (e) {
      toast({ text: (e as Error).message });
    }
  }
  const candidates = (t: Txn) =>
    noShot
      .filter((l) => {
        const amt = t.direction === 'inflow' ? l.creditPaise : l.debitPaise || l.creditPaise;
        return amt === t.amountPaise && t.txnAt && Math.abs(new Date(l.postedAt).getTime() - new Date(t.txnAt).getTime()) <= 3 * 86_400_000;
      })
      .slice(0, 3);
  const setParam = (k: string, v: string) => {
    const sp = new URLSearchParams(params.toString());
    sp.set(k, v);
    router.push(`${path}?${sp.toString()}`);
  };
  const clientName = p.clients.find((c) => c.id === p.clientId)?.name;

  if (!p.clientId)
    return (
      <Card>
        <EmptyState title="No clients yet" body="Map a WhatsApp group to a client first, then upload that client's bank statement here." />
      </Card>
    );

  const txnRow = (t: Txn, extra?: React.ReactNode) => (
    <div className="flex flex-col gap-0.5">
      <div className="flex flex-wrap items-baseline gap-2">
        <Amount className="font-semibold" paise={t.amountPaise} />
        <Utr value={t.utr} copy={false} className="text-[13px] text-text-2" />
      </div>
      <div className="text-[13px] text-text-3">
        <span className="num">{istShortDate(t.txnAt)}</span> · {t.direction === 'inflow' ? t.payer : t.payee} · <a className="underline" href={`/t/${t.id}`}>#{t.shortId}</a>
      </div>
      {extra}
    </div>
  );

  return (
    <>
      <div className="flex flex-wrap items-center gap-2 pb-5">
        <h1 className="mr-2 text-2xl font-semibold">Reconciliation</h1>
        <Select aria-label="Client" className="h-9 w-56 text-sm" value={p.clientId} onChange={(e) => setParam('client', e.target.value)}>
          {p.clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </Select>
        <PeriodSelect value={p.period} current={p.current} />
        {p.canReconcile ? (
          <Button className="ml-auto" variant="secondary" onClick={() => setUpload(true)}>
            <Upload size={16} strokeWidth={1.5} /> Upload statement
          </Button>
        ) : null}
      </div>

      {p.statements === 0 ? (
        <Card>
          <EmptyState
            icon={<Upload size={22} strokeWidth={1.5} />}
            title={`No bank statement for ${clientName}`}
            body="Upload the client's bank statement (CSV or XLSX). Every screenshot is matched by UTR, then by amount + date; anything without a bank entry is flagged."
            action={p.canReconcile ? <Button variant="primary" onClick={() => setUpload(true)}>Upload statement</Button> : null}
          />
        </Card>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Matched by UTR" value={byUtr.length + manual.length} sub={manual.length ? `${manual.length} manual` : 'High confidence'} />
            <Stat label="Matched amt + date" value={byAmt.length} sub="Medium confidence — check" />
            <Stat accent label="Screenshot not in bank" value={notInBank.length} sub="Possible fake, failed or other account" />
            <Stat label="Bank entry w/o screenshot" value={noShot.length} sub="Ask the client for proof" />
          </div>
          <Card className="mt-4">
            <Tabs
              className="px-2"
              value={tab}
              onValueChange={setTab}
              tabs={[
                { value: 'not_in_bank', label: `Not in bank (${notInBank.length})` },
                { value: 'no_shot', label: `No screenshot (${noShot.length})` },
                { value: 'medium', label: `Medium-confidence (${byAmt.length})` },
                { value: 'all', label: `All (${p.txns.length})` },
              ]}
            />
            <div className="hidden grid-cols-2 border-b border-line px-4 py-2 md:grid">
              <span className="micro">Screenshot transaction</span>
              <span className="micro">Candidate bank lines</span>
            </div>
            <ul className="divide-y divide-line">
              {tab === 'not_in_bank' &&
                (notInBank.length ? (
                  notInBank.map((t) => (
                    <li key={t.id} className="grid gap-3 px-4 py-3 md:grid-cols-2">
                      {txnRow(t)}
                      <div className="flex flex-col gap-1.5">
                        {candidates(t).map((l) => (
                          <div key={l.id} className="flex items-center gap-2 text-[13px]">
                            <span className="num text-text-2">{istShortDate(l.postedAt)}</span>
                            <span className="truncate text-text-3">{l.narration}</span>
                            {p.canReconcile ? <Button size="sm" variant="secondary" className="ml-auto" onClick={() => act({ action: 'match', transactionId: t.id, bankLineId: l.id })}>Match</Button> : null}
                          </div>
                        ))}
                        {candidates(t).length === 0 ? <span className="text-[13px] text-text-3">No candidate bank lines</span> : null}
                        {p.canReconcile ? (
                          <button className="self-start text-[13px] text-text-2 underline underline-offset-2" onClick={() => setAccepting(t)}>
                            Mark as accepted with note
                          </button>
                        ) : null}
                      </div>
                    </li>
                  ))
                ) : (
                  <li><EmptyState title="Every screenshot has a bank entry" body="Nothing missing for this period." /></li>
                ))}
              {tab === 'no_shot' &&
                (noShot.length ? (
                  noShot.map((l) => (
                    <li key={l.id} className="grid gap-2 px-4 py-3 md:grid-cols-2">
                      <div className="text-[13px] text-text-3">No screenshot received</div>
                      <div className="flex flex-col gap-1">
                        <div className="flex items-baseline gap-2">
                          <Amount className="font-semibold" paise={l.debitPaise || l.creditPaise} />
                          <Badge>{l.debitPaise ? 'Dr' : 'Cr'}</Badge>
                          <span className="num text-[13px] text-text-2">{istDate(l.postedAt)}</span>
                        </div>
                        <div className="break-all text-[13px] text-text-3">{l.narration}</div>
                        {p.canReconcile ? <button className="self-start text-[13px] underline" onClick={() => act({ action: 'ignore_line', bankLineId: l.id })}>Ignore (not a client payment)</button> : null}
                      </div>
                    </li>
                  ))
                ) : (
                  <li><EmptyState title="No unexplained bank entries" body="Every bank line in this period has a screenshot." /></li>
                ))}
              {(tab === 'medium' ? byAmt : tab === 'all' ? p.txns : []).map((t) => {
                const l = t.bankLineId ? linesById.get(t.bankLineId) : undefined;
                return (
                  <li key={t.id} className="grid gap-2 px-4 py-3 md:grid-cols-2">
                    {txnRow(t)}
                    <div className="flex items-center gap-2 text-[13px]">
                      <Badge tone={t.reconState === 'unmatched' ? 'bad' : t.reconState === 'unreconciled' ? 'neutral' : 'ok'}>
                        {t.reconState === 'matched' ? (t.reconConfidence === 'high' ? 'UTR match' : 'Amount + date') : t.reconState === 'manually_matched' ? (t.reconNote ? 'Accepted' : 'Manual') : t.reconState === 'unmatched' ? 'Not in bank' : 'Not reconciled'}
                      </Badge>
                      <span className="truncate text-text-3">{l?.narration ?? t.reconNote ?? ''}</span>
                      {p.canReconcile && t.bankLineId ? <Button size="sm" variant="ghost" className="ml-auto" onClick={() => act({ action: 'unmatch', transactionId: t.id })}>Unmatch</Button> : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          </Card>
        </>
      )}
      {upload ? <UploadDialog clientId={p.clientId} onClose={() => setUpload(false)} onDone={() => { setUpload(false); router.refresh(); }} /> : null}
      <Dialog
        open={!!accepting}
        onOpenChange={(o) => !o && setAccepting(null)}
        title="Accept without a bank match"
        description="Recorded in the audit log with your note (e.g. paid from the proprietor's personal account)."
      >
        <form
          className="flex flex-col gap-3"
          onSubmit={async (e) => {
            e.preventDefault();
            await act({ action: 'accept', transactionId: accepting!.id, note: String(new FormData(e.currentTarget).get('note')) });
            setAccepting(null);
          }}
        >
          <Input name="note" aria-label="Note" required minLength={3} autoFocus />
          <div className="flex justify-end"><Button type="submit" variant="primary">Accept</Button></div>
        </form>
      </Dialog>
    </>
  );
}

type Preview = {
  headerRow: number;
  headers: string[];
  preview: string[][];
  totalRows: number;
  fingerprint: string;
  mapping: Record<string, string | null | undefined>;
  dateFormat: string | null;
  bankName: string | null;
  savedMapping: boolean;
  dateFormats: string[];
};

const FIELDS: [key: string, label: string, required: boolean][] = [
  ['date', 'Date', true],
  ['narration', 'Narration', true],
  ['ref', 'Reference / Chq no.', false],
  ['debit', 'Debit (withdrawal)', false],
  ['credit', 'Credit (deposit)', false],
  ['amount', 'Single amount column', false],
  ['drcr', 'Dr/Cr indicator', false],
  ['balance', 'Balance', false],
];

/** First upload per bank → map columns once (saved, auto-suggested next time by header fingerprint). */
function UploadDialog({ clientId, onClose, onDone }: { clientId: string; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [file, setFile] = React.useState<File | null>(null);
  const [pv, setPv] = React.useState<Preview | null>(null);
  const [map, setMap] = React.useState<Record<string, string | null | undefined>>({});
  const [fmt, setFmt] = React.useState('DD/MM/YYYY');
  const [bank, setBank] = React.useState('');
  const [busy, setBusy] = React.useState(false);

  async function choose(f: File) {
    setFile(f);
    setBusy(true);
    try {
      const fd = new FormData();
      fd.set('file', f);
      const r = await api<Preview>('/api/recon/preview', { method: 'POST', body: fd });
      setPv(r);
      setMap(r.mapping);
      setFmt(r.dateFormat ?? 'DD/MM/YYYY');
      setBank(r.bankName ?? '');
    } catch (e) {
      toast({ text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }
  async function submit() {
    if (!file || !pv) return;
    setBusy(true);
    try {
      const fd = new FormData();
      fd.set('file', file);
      fd.set('meta', JSON.stringify({ clientId, bankName: bank, headerRow: pv.headerRow, dateFormat: fmt, fingerprint: pv.fingerprint, mapping: map }));
      const r = await api<{ lines: number; skipped: unknown[] }>('/api/recon/statements', { method: 'POST', body: fd });
      toast({ text: `${r.lines} bank lines imported — matching now…` });
      onDone();
    } catch (e) {
      toast({ text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }
  const ok = pv && map.date && map.narration && (map.debit || map.credit || map.amount) && bank.trim().length >= 2;
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Upload bank statement"
      description="CSV or XLSX, up to 10 MB. Map the columns once per bank — it's remembered."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!ok} loading={busy} onClick={submit}>Import & reconcile</Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <input
          type="file"
          accept=".csv,.xlsx"
          aria-label="Statement file"
          className="text-sm file:mr-3 file:h-10 file:rounded-[var(--radius-sm)] file:border file:border-line-strong file:bg-surface file:px-3 file:text-sm"
          onChange={(e) => e.target.files?.[0] && void choose(e.target.files[0])}
        />
        {pv ? (
          <>
            {pv.savedMapping ? <p className="rounded-[var(--radius-sm)] bg-ok-tint px-3 py-2 text-[13px] text-ok">Recognised format — saved mapping for {pv.bankName} applied.</p> : null}
            <Field label="Bank" htmlFor="bank"><Input id="bank" value={bank} onChange={(e) => setBank(e.target.value)} placeholder="HDFC Bank" /></Field>
            <div className="grid gap-3 sm:grid-cols-2">
              {FIELDS.map(([k, label, req]) => (
                <Field key={k} label={`${label}${req ? '' : ' (optional)'}`} htmlFor={`m-${k}`}>
                  <Select id={`m-${k}`} className="h-10 text-sm" value={map[k] ?? ''} onChange={(e) => setMap({ ...map, [k]: e.target.value || null })}>
                    <option value="">—</option>
                    {pv.headers.map((h) => <option key={h} value={h}>{h}</option>)}
                  </Select>
                </Field>
              ))}
              <Field label="Date format" htmlFor="m-fmt">
                <Select id="m-fmt" className="h-10 text-sm" value={fmt} onChange={(e) => setFmt(e.target.value)}>
                  {pv.dateFormats.map((f) => <option key={f} value={f}>{f}</option>)}
                </Select>
              </Field>
            </div>
            <div className="overflow-x-auto rounded-[var(--radius-sm)] border border-line">
              <table className="w-full text-[12px]">
                <thead className="bg-surface-2">
                  <tr>{pv.headers.map((h) => <th key={h} className="whitespace-nowrap px-2 py-1.5 text-left font-medium text-text-2">{h}</th>)}</tr>
                </thead>
                <tbody>
                  {pv.preview.map((r, i) => (
                    <tr key={i} className="border-t border-line">{r.map((v, j) => <td key={j} className="num max-w-56 truncate whitespace-nowrap px-2 py-1">{v}</td>)}</tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-[12px] text-text-3">{pv.totalRows} data rows · header on row {pv.headerRow}</p>
          </>
        ) : busy ? <p className="text-sm text-text-3">Reading file…</p> : null}
      </div>
    </Dialog>
  );
}
