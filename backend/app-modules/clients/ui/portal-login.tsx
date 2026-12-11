'use client';
import * as React from 'react';
import { Button, Card, Field, Input, useToast } from '@ledgerlens/ui';
import { api } from '../../shared/ui/fetch';

/** Client settings → the username and password the client opens their report link with. Emailed along with the link. */
export function ClientPortalLogin({ clientId }: { clientId: string }) {
  const toast = useToast();
  const [saved, setSaved] = React.useState<{ username: string; password: string } | null>(null);
  const [loaded, setLoaded] = React.useState(false);
  const [username, setUsername] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [show, setShow] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => {
    api<{ login: { username: string; password: string } | null }>(`/api/clients/${clientId}/portal-login`)
      .then(({ login }) => {
        setSaved(login);
        setUsername(login?.username ?? '');
        setPassword(login?.password ?? '');
        setLoaded(true);
      })
      .catch((e) => toast({ text: (e as Error).message, tone: 'bad' }));
  }, [clientId, toast]);
  const dirty = username.trim() !== (saved?.username ?? '') || password !== (saved?.password ?? '');
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api(`/api/clients/${clientId}/portal-login`, { method: 'PUT', json: { username: username.trim(), password } });
      setSaved({ username: username.trim(), password });
      toast({ text: 'Login saved. To send it, use Send email in Reports → Share.', tone: 'ok' });
    } catch (err) {
      toast({ text: (err as Error).message, tone: 'bad' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card className="mt-5 max-w-xl p-5">
      <h2 className="text-base font-semibold">Client login</h2>
      <p className="mt-1 text-[13px] text-text-3">The client signs in with this to open their report link. It is sent with the link by email.</p>
      <form onSubmit={save} autoComplete="off" className="mt-4 flex flex-col gap-4">
        <Field label="Username" htmlFor="portal_username"><Input id="portal_username" autoComplete="off" autoCapitalize="none" spellCheck={false} value={username} minLength={3} maxLength={60} required disabled={!loaded} onChange={(e) => setUsername(e.target.value)} /></Field>
        <Field label="Password (at least 8 characters)" htmlFor="portal_password"><Input id="portal_password" type={show ? 'text' : 'password'} autoComplete="new-password" value={password} minLength={8} maxLength={64} required disabled={!loaded} onChange={(e) => setPassword(e.target.value)} /></Field>
        <div className="flex justify-between">
          <Button type="button" variant="ghost" onClick={() => setShow(!show)}>{show ? 'Hide password' : 'Show password'}</Button>
          <Button type="submit" variant="primary" disabled={!loaded || !dirty} loading={busy}>Save login</Button>
        </div>
      </form>
    </Card>
  );
}
