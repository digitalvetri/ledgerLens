'use client';
import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { CheckCircle2 } from 'lucide-react';
import { brand } from '@ledgerlens/config/brand';
import { Button, Card, Field, Input, StepWizard, useToast } from '@ledgerlens/ui';
import { LiveConnection } from '@/components/shell/live';
import { ConnectPanel, type Conn } from '@/components/wa/connect-panel';
import { GroupMappingTable } from '@/components/wa/group-mapping';
import { ApiKeysForm } from '@/components/settings/api-keys-form';
import type { GroupMapping } from '@/lib/data/groups';
import { api } from '@/lib/fetch';

const STEPS = ['Firm', 'AI key', 'Connect WhatsApp', 'Map groups', 'Done'];

export function OnboardingWizard(p: { step: number; conn: Conn | null; mapping: GroupMapping | null; userName: string; firmName?: string; hasKey: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [step, setStep] = React.useState(p.step);
  const [busy, setBusy] = React.useState(false);
  const [volume, setVolume] = React.useState<'lt1k' | '1to5k' | 'gt5k'>('1to5k');
  const [mapping, setMapping] = React.useState(p.mapping);

  async function createFirm(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    try {
      await api('/api/firms', { json: { name: String(f.get('name')), gstin: String(f.get('gstin') ?? ''), monthlyVolume: volume } });
      setStep(1);
      router.refresh();
    } catch (err) {
      toast({ text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }
  async function finish() {
    await api('/api/firms/onboarded', { method: 'POST' });
    setStep(4);
  }
  const onConnected = React.useCallback(async () => {
    setStep(3);
    const conns = await api<{ connections: { id: string; status: string }[] }>('/api/wa/connections');
    const id = conns.connections.find((c) => c.status === 'connected')?.id;
    if (id) await api(`/api/wa/connections/${id}/sync`, { json: { autoCreateClients: false } }).catch(() => null);
    setMapping(await api<GroupMapping>('/api/groups'));
  }, []);

  return (
    <div className="min-h-dvh bg-bg">
      {step > 0 ? <LiveConnection /> : null}
      <header className="flex h-16 items-center border-b border-line px-4 sm:px-8">
        <span className="flex items-center gap-2 font-semibold"><span aria-hidden className="text-gold">◆</span> {brand.name}</span>
      </header>
      <main id="main" className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-8">
        <StepWizard steps={STEPS} current={step} />
        {step === 0 ? (
          <Card className="p-6">
            <h1 className="text-2xl font-semibold">Welcome, {p.userName.split(' ')[0]}</h1>
            <p className="mt-1 text-text-2">Tell us about your firm.</p>
            <form onSubmit={createFirm} className="mt-6 flex flex-col gap-4">
              <Field label="Firm name" htmlFor="name">
                <Input id="name" name="name" placeholder="Sharma & Associates" required minLength={2} autoFocus />
              </Field>
              <Field label="GSTIN (optional)" htmlFor="gstin" hint="Used on your GST invoices.">
                <Input id="gstin" name="gstin" className="uppercase" maxLength={15} />
              </Field>
              <fieldset className="flex flex-col gap-2">
                <legend className="mb-1 text-[13px] font-medium text-text-2">Monthly volume</legend>
                <div className="flex flex-wrap gap-2">
                  {([['lt1k', '< 1,000'], ['1to5k', '1–5k'], ['gt5k', '5k+']] as const).map(([v, l]) => (
                    <label key={v} className={`flex h-11 cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] border px-4 text-sm ${volume === v ? 'border-text bg-surface' : 'border-line-strong'}`}>
                      <input type="radio" name="volume" value={v} checked={volume === v} onChange={() => setVolume(v)} className="accent-[var(--text)]" /> {l}
                    </label>
                  ))}
                </div>
              </fieldset>
              <div className="flex justify-end gap-2 pt-2">
                <Button type="submit" variant="accent" loading={busy}>Continue</Button>
              </div>
            </form>
          </Card>
        ) : null}
        {step === 1 ? (
          <>
            <ApiKeysForm compact readOnly={false} state={{ anthropicHint: null, anthropicVerifiedAt: null, resendHint: null, emailFrom: null, awaitingKey: 0 }} onSaved={() => setStep(2)} />
            <div className="flex justify-between">
              <span />
              <button type="button" className="h-10 text-sm text-text-2 underline underline-offset-2" onClick={() => setStep(2)}>
                Skip — screenshots will wait until a key is added
              </button>
            </div>
          </>
        ) : null}
        {step === 2 ? (
          <>
            <ConnectPanel initial={p.conn} canManage onConnected={onConnected} primaryNext={<Button variant="accent" onClick={() => setStep(3)}>Map groups to clients</Button>} />
            <div className="flex justify-between">
              <span />
              <button type="button" className="h-10 text-sm text-text-2 underline underline-offset-2" onClick={finish}>
                Skip for now
              </button>
            </div>
          </>
        ) : null}
        {step === 3 ? (
          <>
            {mapping ? <GroupMappingTable data={mapping} canManage saveLabel="Save mapping" onSaved={finish} /> : null}
            <div className="flex justify-between">
              <Button variant="ghost" onClick={() => setStep(2)}>Back</Button>
              <button type="button" className="h-10 text-sm text-text-2 underline underline-offset-2" onClick={finish}>
                Skip — I&apos;ll map groups later
              </button>
            </div>
          </>
        ) : null}
        {step === 4 ? (
          <Card className="flex flex-col items-center gap-3 p-10 text-center">
            <CheckCircle2 size={36} strokeWidth={1.5} className="text-ok" />
            <h1 className="text-2xl font-semibold">You&apos;re set up</h1>
            <p className="max-w-md text-text-2">The next screenshot posted in a mapped group will appear on your dashboard within seconds.</p>
            <Link href="/dashboard" className="mt-2 inline-flex h-11 items-center rounded-[var(--radius-sm)] bg-gold px-5 text-sm font-medium text-[#1b1406]">
              Go to dashboard
            </Link>
          </Card>
        ) : null}
      </main>
    </div>
  );
}
