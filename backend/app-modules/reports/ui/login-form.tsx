'use client';
import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Lock } from 'lucide-react';
import { Button, Field, Input } from '@ledgerlens/ui';

/** The client signs in with the username and password their auditor gave them. */
export function LoginForm({ token }: { token: string }) {
  const router = useRouter();
  const [username, setUsername] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [msg, setMsg] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const r = await fetch(`/c/${token}/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password }) });
      const j = (await r.json().catch(() => ({}))) as { ok?: boolean; reason?: string };
      if (j.ok) router.refresh();
      else setMsg(j.reason === 'locked' ? 'Too many tries. Please wait 15 minutes and try again.' : j.reason === 'inactive' ? 'This link is no longer active.' : 'The username or password is not right. Please try again.');
    } catch {
      setMsg('Could not connect. Please try again.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="mx-auto flex min-h-dvh max-w-sm flex-col justify-center gap-5 px-6">
      <div className="grid size-12 place-items-center rounded-full bg-gold-tint text-gold-ink"><Lock size={22} /></div>
      <div>
        <h1 className="text-xl font-semibold">Sign in to see your accounts</h1>
        <p className="mt-1 text-sm text-text-2">Use the username and password your auditor sent you.</p>
      </div>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <Field label="Username" htmlFor="username"><Input id="username" autoComplete="username" autoCapitalize="none" spellCheck={false} autoFocus value={username} onChange={(e) => setUsername(e.target.value)} className="h-12" /></Field>
        <Field label="Password" htmlFor="password"><Input id="password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} className="h-12" /></Field>
        {msg ? <p role="alert" className="text-sm text-bad">{msg}</p> : null}
        <Button type="submit" variant="accent" className="h-12" disabled={!username.trim() || !password} loading={busy}>Sign in</Button>
      </form>
    </main>
  );
}
