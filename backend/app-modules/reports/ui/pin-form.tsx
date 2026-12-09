'use client';
import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Lock } from 'lucide-react';
import { Button, Input } from '@ledgerlens/ui';

export function PinForm({ token }: { token: string }) {
  const router = useRouter();
  const [pin, setPin] = React.useState('');
  const [msg, setMsg] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    const r = await fetch(`/c/${token}/pin`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pin }) });
    const j = (await r.json().catch(() => ({}))) as { ok?: boolean; reason?: string };
    setBusy(false);
    if (j.ok) router.refresh();
    else setMsg(j.reason === 'locked' ? 'Too many tries. Please wait 15 minutes and try again.' : j.reason === 'inactive' ? 'This link is no longer active.' : 'That PIN is not right. Please try again.');
  }
  return (
    <main className="mx-auto flex min-h-dvh max-w-sm flex-col justify-center gap-5 px-6">
      <div className="grid size-12 place-items-center rounded-full bg-gold-tint text-gold-ink"><Lock size={22} /></div>
      <div>
        <h1 className="text-xl font-semibold">Enter the 4-digit PIN</h1>
        <p className="mt-1 text-sm text-text-2">Your auditor shared this PIN with you along with the link.</p>
      </div>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <Input aria-label="PIN" inputMode="numeric" autoComplete="one-time-code" autoFocus maxLength={4} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 4))} className="num h-14 text-center text-2xl tracking-[0.5em]" />
        {msg ? <p role="alert" className="text-sm text-bad">{msg}</p> : null}
        <Button type="submit" variant="accent" className="h-12" disabled={pin.length !== 4} loading={busy}>Open report</Button>
      </form>
    </main>
  );
}
