'use client';
import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Check } from 'lucide-react';
import { Button, Dialog, Field, Input, Select, cn, useToast } from '@ledgerlens/ui';
import { ApiError, api } from '../../shared/ui/fetch';
import type { AccountRow, FileRow } from './client-statements';

function useDone(onClose: () => void) {
  const router = useRouter();
  const toast = useToast();
  return (text: string) => {
    toast({ text, tone: 'ok' });
    onClose();
    router.refresh();
  };
}

/* ------------------------------------------------------------------ Map columns */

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
  ['narration', 'Narration / description', true],
  ['debit', 'Money out (debit / withdrawal)', false],
  ['credit', 'Money in (credit / deposit)', false],
  ['balance', 'Balance', false],
  ['ref', 'Reference / cheque no.', false],
  ['amount', 'Single amount column', false],
  ['drcr', 'Dr/Cr column', false],
];

/** Same mapping UI as the old Recon upload: done once per bank layout, remembered by the header. */
export function MapColumnsDialog({ file, onClose }: { file: FileRow; onClose: () => void }) {
  const toast = useToast();
  const done = useDone(onClose);
  const [pv, setPv] = React.useState<Preview | null>(null);
  const [map, setMap] = React.useState<Record<string, string | null | undefined>>({});
  const [fmt, setFmt] = React.useState('DD/MM/YYYY');
  const [bank, setBank] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);

  React.useEffect(() => {
    let live = true;
    api<Preview>(`/api/statements/${file.id}/preview`)
      .then((r) => {
        if (!live) return;
        setPv(r);
        setMap(r.mapping);
        setFmt(r.dateFormat ?? 'DD/MM/YYYY');
        setBank(r.bankName ?? file.detectedBank ?? '');
      })
      .catch((e: Error) => live && setErr(e.message));
    return () => {
      live = false;
    };
  }, [file.id, file.detectedBank]);

  async function submit() {
    if (!pv) return;
    setBusy(true);
    try {
      const r = await api<{ rows: number; skipped: number }>(`/api/statements/${file.id}/mapping`, {
        json: { bankName: bank.trim(), headerRow: pv.headerRow, dateFormat: fmt, fingerprint: pv.fingerprint, mapping: map },
      });
      done(`${r.rows} rows read${r.skipped ? ` (${r.skipped} skipped)` : ''} — saving them now. Next ${bank.trim()} file maps itself.`);
    } catch (e) {
      toast({ text: (e as Error).message, tone: 'bad' });
    } finally {
      setBusy(false);
    }
  }
  const ok = pv && map.date && map.narration && (map.debit || map.credit || map.amount) && bank.trim().length >= 2;

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Map columns"
      description={`${file.fileName} — tell us which column is which. We remember it for this bank's layout.`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!ok} loading={busy} onClick={submit}>Save and read file</Button>
        </>
      }
    >
      {err ? (
        <p className="text-sm text-bad">{err}</p>
      ) : !pv ? (
        <p className="text-sm text-text-3" role="status">Reading file…</p>
      ) : (
        <div className="flex flex-col gap-4">
          <Field label="Bank" htmlFor="map-bank"><Input id="map-bank" className="h-11" value={bank} onChange={(e) => setBank(e.target.value)} placeholder="HDFC Bank" /></Field>
          <div className="grid gap-3 sm:grid-cols-2">
            {FIELDS.map(([k, label, req]) => (
              <Field key={k} label={`${label}${req ? '' : ' (optional)'}`} htmlFor={`m-${k}`}>
                <Select id={`m-${k}`} className="h-11 text-sm" value={map[k] ?? ''} onChange={(e) => setMap({ ...map, [k]: e.target.value || null })}>
                  <option value="">—</option>
                  {pv.headers.filter(Boolean).map((h) => <option key={h} value={h}>{h}</option>)}
                </Select>
              </Field>
            ))}
            <Field label="Date format" htmlFor="m-fmt">
              <Select id="m-fmt" className="h-11 text-sm" value={fmt} onChange={(e) => setFmt(e.target.value)}>
                {pv.dateFormats.map((f) => <option key={f} value={f}>{f}</option>)}
              </Select>
            </Field>
          </div>
          <div className="overflow-x-auto rounded-[var(--radius-sm)] border border-line">
            <table className="w-full text-[12px]">
              <thead className="bg-surface-2">
                <tr>{pv.headers.map((h, i) => <th key={`${h}-${i}`} className="whitespace-nowrap px-2 py-1.5 text-left font-medium text-text-2">{h}</th>)}</tr>
              </thead>
              <tbody>
                {pv.preview.map((r, i) => (
                  <tr key={i} className="border-t border-line">{r.map((v, j) => <td key={j} className="num max-w-56 truncate whitespace-nowrap px-2 py-1">{v}</td>)}</tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-[12px] text-text-3">{pv.totalRows} data rows · header on row {pv.headerRow}</p>
        </div>
      )}
    </Dialog>
  );
}

/* ------------------------------------------------------------------ Choose account */

const last4Of = (m: string | null) => m?.match(/(\d{4})\D*$/)?.[1] ?? '';

export function ChooseAccountDialog({ file, accounts, onClose }: { file: FileRow; accounts: AccountRow[]; onClose: () => void }) {
  const toast = useToast();
  const done = useDone(onClose);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [bankName, setBankName] = React.useState(file.detectedBank ?? '');
  const [digits, setDigits] = React.useState(last4Of(file.detectedMasked));
  const [ifsc, setIfsc] = React.useState('');
  const [nickname, setNickname] = React.useState('');

  async function send(key: string, json: unknown, label: string) {
    setBusy(key);
    try {
      await api(`/api/statements/${file.id}/account`, { json });
      done(`Reading ${file.fileName} into ${label}…`);
    } catch (e) {
      toast({ text: (e as Error).message, tone: 'bad' });
    } finally {
      setBusy(null);
    }
  }
  const createLabel = `${bankName.trim() || 'Bank'}${digits ? ` XX${digits.slice(-4)}` : ''}`;
  const canCreate = bankName.trim().length >= 2 && /\d{4}$/.test(digits);

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Which account is this?" description={`${file.fileName}${file.detectedBank || file.detectedMasked ? ` — looks like ${[file.detectedBank, file.detectedMasked].filter(Boolean).join(' ')}` : ''}`}>
      <div className="flex flex-col gap-5">
        {accounts.length ? (
          <div className="flex flex-col gap-2">
            <span className="micro">Pick an existing account</span>
            <ul className="flex flex-col gap-2">
              {accounts.map((a) => {
                const likely = !!a.last4 && a.last4 === last4Of(file.detectedMasked);
                return (
                  <li key={a.id}>
                    <button
                      type="button"
                      disabled={!!busy}
                      onClick={() => send(a.id, { bankAccountId: a.id }, a.label)}
                      className={cn('flex min-h-12 w-full items-center justify-between gap-3 rounded-[var(--radius-sm)] border px-3 text-left text-sm hover:bg-surface-2', likely ? 'border-gold' : 'border-line-strong')}
                    >
                      <span className="truncate font-medium">{a.label}</span>
                      {busy === a.id ? <span className="text-[12px] text-text-3">Saving…</span> : likely ? <span className="inline-flex items-center gap-1 text-[12px] text-gold-ink"><Check size={14} /> Same last 4 digits</span> : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}
        <form
          className="flex flex-col gap-3 rounded-[var(--radius-sm)] border border-line bg-surface-2 p-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (canCreate) void send('create', { create: { bankName: bankName.trim(), accountMasked: `XX${digits.slice(-4)}`, ifsc: ifsc.trim() || undefined, nickname: nickname.trim() || undefined } }, createLabel);
          }}
        >
          <span className="micro">{accounts.length ? 'Or add it as a new account' : 'Add the account'}</span>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Bank" htmlFor="ca-bank"><Input id="ca-bank" className="h-11" value={bankName} onChange={(e) => setBankName(e.target.value)} placeholder="HDFC Bank" required /></Field>
            <Field label="Last 4 digits" htmlFor="ca-digits"><Input id="ca-digits" className="num h-11" inputMode="numeric" maxLength={4} value={digits} onChange={(e) => setDigits(e.target.value.replace(/\D/g, '').slice(0, 4))} placeholder="1234" required /></Field>
            <Field label="IFSC (optional)" htmlFor="ca-ifsc"><Input id="ca-ifsc" className="h-11 uppercase" value={ifsc} onChange={(e) => setIfsc(e.target.value.toUpperCase())} placeholder="HDFC0001234" /></Field>
            <Field label="Nickname (optional)" htmlFor="ca-nick"><Input id="ca-nick" className="h-11" value={nickname} onChange={(e) => setNickname(e.target.value)} placeholder="Shop current account" /></Field>
          </div>
          <Button type="submit" variant="secondary" disabled={!canCreate || !!busy} loading={busy === 'create'} className="self-start">
            Create {createLabel} and use it
          </Button>
        </form>
      </div>
    </Dialog>
  );
}

/* ------------------------------------------------------------------ Enter password */

export function PasswordDialog({ file, accounts, onClose }: { file: FileRow; accounts: AccountRow[]; onClose: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const done = useDone(onClose);
  const [pw, setPw] = React.useState('');
  const [remember, setRemember] = React.useState(true);
  const [busy, setBusy] = React.useState(false);
  const known = !!file.bankAccountId;
  const [acct, setAcct] = React.useState(known ? '' : accounts.length === 1 ? accounts[0]!.id : '');
  const [askAccount, setAskAccount] = React.useState(!known && accounts.length > 1);
  const [bankName, setBankName] = React.useState(file.detectedBank ?? '');
  const [digits, setDigits] = React.useState(last4Of(file.detectedMasked));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const body: Record<string, unknown> = { password: pw, remember };
      if (!known && acct && acct !== 'new') body.bankAccountId = acct;
      if (!known && (acct === 'new' || (!accounts.length && bankName.trim().length >= 2 && digits.length === 4))) body.create = { bankName: bankName.trim(), accountMasked: `XX${digits}` };
      const r = await api<{ parseStatus?: string }>(`/api/statements/${file.id}/password`, { json: body });
      if (r.parseStatus === 'needs_password') {
        toast({ text: 'That password did not open the file — try again', tone: 'bad' });
        router.refresh();
        return;
      }
      done(remember ? 'Password saved for this account — opening the file…' : 'Opening the file…');
    } catch (e) {
      if (e instanceof ApiError && e.body.needAccount) setAskAccount(true);
      toast({ text: (e as Error).message, tone: 'bad' });
    } finally {
      setBusy(false);
    }
  }
  const showNew = askAccount && (acct === 'new' || !accounts.length);

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && !busy && onClose()}
      title="Enter PDF password"
      description={`${file.fileName} is locked. Banks often use the customer ID, or name + date of birth (e.g. RAVI0112).`}
    >
      <form className="flex flex-col gap-4" onSubmit={submit} autoComplete="off">
        <Field label="Password" htmlFor="pdf-pw">
          <Input id="pdf-pw" type="password" className="h-11" autoComplete="new-password" autoFocus required value={pw} onChange={(e) => setPw(e.target.value)} />
        </Field>
        {askAccount ? (
          <Field label="Which account is this file for?" htmlFor="pdf-acct">
            <Select id="pdf-acct" className="h-11 text-sm" value={acct} onChange={(e) => setAcct(e.target.value)} required>
              <option value="">Choose…</option>
              {accounts.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
              <option value="new">A new account…</option>
            </Select>
          </Field>
        ) : null}
        {showNew ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Bank" htmlFor="pw-bank"><Input id="pw-bank" className="h-11" value={bankName} onChange={(e) => setBankName(e.target.value)} required /></Field>
            <Field label="Last 4 digits" htmlFor="pw-digits"><Input id="pw-digits" className="num h-11" inputMode="numeric" maxLength={4} required value={digits} onChange={(e) => setDigits(e.target.value.replace(/\D/g, '').slice(0, 4))} /></Field>
          </div>
        ) : null}
        <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm">
          <input type="checkbox" className="size-5 accent-[var(--color-gold)]" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
          <span>Remember for this account <span className="block text-[12px] text-text-3">Stored encrypted, so next month&apos;s statement opens by itself.</span></span>
        </label>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button type="submit" variant="primary" loading={busy} disabled={!pw}>{busy && !remember ? 'Opening…' : 'Open file'}</Button>
        </div>
      </form>
    </Dialog>
  );
}
