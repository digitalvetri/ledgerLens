'use client';
import * as React from 'react';
import { useRouter } from 'next/navigation';
import { CheckCircle2, KeyRound } from 'lucide-react';
import { Badge, Button, Card, Field, Input, useToast } from '@ledgerlens/ui';
import { api } from '../../shared/ui/fetch';

export interface KeyState {
  anthropicHint: string | null;
  anthropicVerifiedAt: string | null;
  resendHint: string | null;
  emailFrom: string | null;
  awaitingKey: number;
}

/** Bring-your-own API keys. Keys are write-only: after saving, only the last 4 characters are ever shown. */
export function ApiKeysForm({ state, readOnly, compact, onSaved }: { state: KeyState; readOnly: boolean; compact?: boolean; onSaved?: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = React.useState<string | null>(null);
  const [err, setErr] = React.useState<Record<string, string>>({});

  async function save(kind: 'anthropic' | 'email', e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    setBusy(kind);
    setErr({});
    try {
      const body = kind === 'anthropic' ? { anthropicKey: String(f.get('anthropicKey')) } : { resendKey: String(f.get('resendKey') || '') || undefined, emailFrom: String(f.get('emailFrom') ?? '') };
      const r = await api<{ checks: Record<string, string>; released: number }>('/api/firm/api-keys', { method: 'PUT', json: body });
      toast({ text: kind === 'anthropic' ? `Anthropic key saved (${r.checks.anthropic})${r.released ? ` — reading ${r.released} waiting screenshot${r.released === 1 ? '' : 's'} now` : ''}` : 'Email settings saved' });
      form.reset();
      router.refresh();
      onSaved?.();
    } catch (x) {
      const field = (x as { body?: { field?: string } }).body?.field ?? kind;
      setErr({ [field]: (x as Error).message });
    } finally {
      setBusy(null);
    }
  }
  async function remove(key: 'anthropic' | 'resend') {
    if (!confirm(key === 'anthropic' ? 'Remove the Anthropic key? New screenshots will be stored but not read until a key is added.' : 'Remove the Resend key? Emails fall back to the default sender.')) return;
    await api(`/api/firm/api-keys?key=${key}`, { method: 'DELETE' });
    router.refresh();
  }

  return (
    <div className="flex max-w-2xl flex-col gap-4">
      <Card className="p-5">
        <div className="mb-1 flex flex-wrap items-center gap-2">
          <KeyRound size={18} strokeWidth={1.5} aria-hidden />
          <h2 className="text-[18px] font-semibold">Anthropic API key</h2>
          {state.anthropicHint ? <Badge tone="ok"><CheckCircle2 size={12} /> Saved {state.anthropicHint}</Badge> : <Badge tone="warn">Required</Badge>}
        </div>
        <p className="text-sm text-text-2">
          Screenshots are read with your own Claude account, so AI usage is billed by Anthropic directly to you (typically well under ₹1 per screenshot). Create a key at{' '}
          <a className="underline" href="https://console.anthropic.com/settings/keys" target="_blank" rel="noreferrer">console.anthropic.com</a> → API keys.
        </p>
        {state.awaitingKey > 0 && !state.anthropicHint ? (
          <p role="status" className="mt-3 rounded-[var(--radius-sm)] bg-warn-tint px-3 py-2 text-[13px] text-warn">
            {state.awaitingKey} screenshot{state.awaitingKey === 1 ? ' is' : 's are'} stored and waiting — they are read automatically once you save a key.
          </p>
        ) : null}
        {!readOnly ? (
          <form onSubmit={(e) => save('anthropic', e)} className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
            <div className="flex-1">
              <Field label={state.anthropicHint ? 'Replace key' : 'API key'} htmlFor="anthropicKey" error={err.anthropicKey ?? err.anthropic}>
                <Input id="anthropicKey" name="anthropicKey" type="password" autoComplete="off" spellCheck={false} placeholder="sk-ant-…" className="num" required aria-invalid={!!(err.anthropicKey ?? err.anthropic)} />
              </Field>
            </div>
            <Button type="submit" variant={compact ? 'accent' : 'primary'} loading={busy === 'anthropic'}>Check & save</Button>
          </form>
        ) : null}
        {state.anthropicHint && !readOnly ? (
          <button className="mt-3 text-[13px] text-text-2 underline underline-offset-2" onClick={() => remove('anthropic')}>Remove key</button>
        ) : null}
      </Card>
      {!compact ? (
        <Card className="p-5">
          <div className="mb-1 flex flex-wrap items-center gap-2">
            <h2 className="text-[18px] font-semibold">Email (optional)</h2>
            {state.resendHint ? <Badge tone="ok">Resend {state.resendHint}</Badge> : <Badge>Default sender</Badge>}
          </div>
          <p className="text-sm text-text-2">Send invites, alerts and scheduled exports from your own domain with a Resend key. Leave empty to use the default sender.</p>
          {!readOnly ? (
            <form onSubmit={(e) => save('email', e)} className="mt-4 grid gap-3 sm:grid-cols-2">
              <Field label="Resend API key" htmlFor="resendKey" error={err.resendKey}>
                <Input id="resendKey" name="resendKey" type="password" autoComplete="off" spellCheck={false} placeholder={state.resendHint ? `Saved ${state.resendHint}` : 're_…'} className="num" />
              </Field>
              <Field label="From address" htmlFor="emailFrom" error={err.emailFrom} hint="A verified sender on your Resend domain.">
                <Input id="emailFrom" name="emailFrom" defaultValue={state.emailFrom ?? ''} placeholder="Sharma & Associates <ledger@yourfirm.in>" />
              </Field>
              <div className="flex items-center justify-between sm:col-span-2">
                {state.resendHint ? <button type="button" className="text-[13px] text-text-2 underline" onClick={() => remove('resend')}>Remove Resend key</button> : <span />}
                <Button type="submit" variant="secondary" loading={busy === 'email'}>Save email settings</Button>
              </div>
            </form>
          ) : null}
        </Card>
      ) : null}
    </div>
  );
}
