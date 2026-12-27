'use client';
import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Plug } from 'lucide-react';
import { Badge, Button, Card, Field, Input, Select, useToast } from '@ledgerlens/ui';
import type { ConnectionView, FetchResult } from '../server/connections';
import { api } from '../../shared/ui/fetch';

type Client = { id: string; name: string };
type Prop = { type?: string | string[]; enum?: unknown[]; description?: string; title?: string; format?: string };
const FILES = '__files__';

const words = (k: string) => {
  const s = k.replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
};

/** Settings → Connections: connect another project over MCP and take its data into a client's Documents. */
export function ConnectionsView({ connections, clients, canManage, canFetch }: { connections: ConnectionView[]; clients: Client[]; canManage: boolean; canFetch: boolean }) {
  return (
    <div className="flex max-w-2xl flex-col gap-4">
      {canManage ? <ConnectForm /> : null}
      {!connections.length && !canManage ? <Card className="p-5 text-sm text-text-2">No project is connected. An owner or admin can connect one here.</Card> : null}
      {connections.map((x) => <ConnectionCard key={x.id} x={x} clients={clients} canManage={canManage} canFetch={canFetch} />)}
    </div>
  );
}

function ConnectForm() {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    setBusy(true);
    setErr(null);
    try {
      await api('/api/firm/connections', { json: { name: f.get('name'), url: f.get('url'), key: String(f.get('key') ?? '') || undefined } });
      form.reset();
      toast({ text: 'Connected' });
      router.refresh();
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card className="p-5">
      <div className="mb-1 flex items-center gap-2">
        <Plug size={18} strokeWidth={1.5} aria-hidden />
        <h2 className="text-[18px] font-semibold">Connect another project (MCP)</h2>
      </div>
      <p className="text-sm text-text-2">Its files and data come into the Documents of the client you choose, and are read into the Ledger like any uploaded file.</p>
      <form onSubmit={submit} className="mt-4 grid gap-3 sm:grid-cols-2">
        <Field label="Name" htmlFor="mcp-name"><Input id="mcp-name" name="name" placeholder="Billing project" maxLength={80} required /></Field>
        <Field label="Key" htmlFor="mcp-key" hint="From the other project. Leave empty if it has none."><Input id="mcp-key" name="key" type="password" autoComplete="off" spellCheck={false} /></Field>
        <div className="sm:col-span-2"><Field label="MCP address" htmlFor="mcp-url"><Input id="mcp-url" name="url" inputMode="url" autoComplete="off" spellCheck={false} placeholder="https://project.example.com/mcp" required /></Field></div>
        {err ? <p role="alert" className="text-[13px] text-bad sm:col-span-2">{err}</p> : null}
        <div className="flex justify-end sm:col-span-2"><Button type="submit" variant="primary" loading={busy}>Connect</Button></div>
      </form>
    </Card>
  );
}

function ConnectionCard({ x, clients, canManage, canFetch }: { x: ConnectionView; clients: Client[]; canManage: boolean; canFetch: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = React.useState<string | null>(null);
  const [clientId, setClientId] = React.useState('');
  const [what, setWhat] = React.useState(x.tools[0]?.name ?? FILES);
  const [err, setErr] = React.useState<string | null>(null);
  const [done, setDone] = React.useState<(FetchResult & { clientId: string }) | null>(null);
  const [newKey, setNewKey] = React.useState(false);
  const tool = x.tools.find((t) => t.name === what);
  const props = Object.entries((tool?.schema.properties ?? {}) as Record<string, Prop>).filter(([k]) => k !== 'cursor');
  const required = new Set((tool?.schema.required ?? []) as string[]);

  async function run(kind: string, fn: () => Promise<void>) {
    setBusy(kind);
    setErr(null);
    try {
      await fn();
      router.refresh();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  }
  const get = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const args = Object.fromEntries(props.map(([k]) => [k, String(f.get(`arg:${k}`) ?? '')]));
    setDone(null);
    void run('get', async () => setDone({ ...(await api<FetchResult>(`/api/firm/connections/${x.id}/fetch`, { json: { clientId, tool: what === FILES ? null : what, args } })), clientId }));
  };
  const saveKey = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const key = String(new FormData(e.currentTarget).get('key') ?? '');
    void run('key', async () => {
      await api(`/api/firm/connections/${x.id}`, { method: 'PATCH', json: { key } });
      setNewKey(false);
      toast({ text: 'Key saved' });
    });
  };
  const remove = () => {
    if (!confirm(`Disconnect ${x.name}? Its key is deleted. Documents already taken stay.`)) return;
    void run('remove', async () => void (await api(`/api/firm/connections/${x.id}`, { method: 'DELETE' })));
  };

  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-[18px] font-semibold">{x.name}</h2>
        <Badge tone="ok">Connected</Badge>
        {x.keyHint ? <Badge>Key {x.keyHint}</Badge> : null}
      </div>
      <p className="mt-1 break-all text-[13px] text-text-3">{x.url}</p>
      {x.lastFetchedAt ? <p className="mt-1 text-[13px] text-text-2" suppressHydrationWarning>Last data taken {new Date(x.lastFetchedAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' })}</p> : null}
      {canFetch ? (
        <form onSubmit={get} className="mt-4 grid gap-3 sm:grid-cols-2">
          <Field label="Client" htmlFor={`c-${x.id}`}>
            <Select id={`c-${x.id}`} value={clientId} onChange={(e) => setClientId(e.target.value)} required>
              <option value="">Choose a client</option>
              {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </Field>
          <Field label="What to get" htmlFor={`w-${x.id}`} hint={tool?.description ?? undefined}>
            <Select id={`w-${x.id}`} value={what} onChange={(e) => setWhat(e.target.value)}>
              {x.tools.map((t) => <option key={t.name} value={t.name}>{t.title === t.name ? words(t.name) : t.title}</option>)}
              {x.hasFiles ? <option value={FILES}>All files it shares</option> : null}
            </Select>
          </Field>
          {props.map(([k, p]) => {
            const id = `${x.id}-${what}-${k}`;
            const kind = Array.isArray(p.type) ? p.type.find((t) => t !== 'null') : p.type;
            const options = p.enum?.map(String) ?? (kind === 'boolean' ? ['true', 'false'] : null);
            const need = required.has(k);
            return (
              <Field key={id} label={`${p.title ?? words(k)}${need ? '' : ' (optional)'}`} htmlFor={id} hint={p.description ?? (kind === 'array' ? 'Separate with commas' : undefined)}>
                {options ? (
                  <Select id={id} name={`arg:${k}`} required={need} defaultValue="">
                    <option value="">{need ? 'Choose' : 'Any'}</option>
                    {options.map((o) => <option key={o} value={o}>{kind === 'boolean' ? (o === 'true' ? 'Yes' : 'No') : o}</option>)}
                  </Select>
                ) : (
                  <Input id={id} name={`arg:${k}`} required={need} type={p.format === 'date' ? 'date' : 'text'} inputMode={kind === 'number' || kind === 'integer' ? 'decimal' : undefined} />
                )}
              </Field>
            );
          })}
          <div className="flex justify-end sm:col-span-2"><Button type="submit" variant="primary" loading={busy === 'get'} disabled={!!busy}>Get data</Button></div>
        </form>
      ) : null}
      {err ? <p role="alert" className="mt-3 text-[13px] text-bad">{err}</p> : null}
      {done ? (
        <div role="status" className="mt-3 rounded-[var(--radius-sm)] bg-surface-2 px-3 py-2 text-[13px]">
          <p>
            {done.saved ? `${done.saved} new file${done.saved === 1 ? '' : 's'} saved in Documents${done.rows ? ` (${done.rows} row${done.rows === 1 ? '' : 's'} as Excel)` : ''}.` : 'Nothing new.'}
            {done.already ? ` ${done.already} already taken before.` : ''}{' '}
            {done.saved ? <Link className="underline" href={`/clients/${done.clientId}?tab=documents`}>Open Documents</Link> : null}
          </p>
          {done.skipped.map((s, i) => <p key={i}>{s.name}: {s.reason}</p>)}
          {done.notes.map((n, i) => <p key={i} className="text-text-2">{n}</p>)}
        </div>
      ) : null}
      {newKey ? (
        <form onSubmit={saveKey} className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
          <div className="flex-1"><Field label="New key" htmlFor={`k-${x.id}`}><Input id={`k-${x.id}`} name="key" type="password" autoComplete="off" spellCheck={false} required /></Field></div>
          <Button type="submit" loading={busy === 'key'}>Save key</Button>
        </form>
      ) : null}
      {x.hiddenTools ? <p className="mt-3 text-[13px] text-text-3">{x.hiddenTools} action{x.hiddenTools === 1 ? '' : 's'} that may change data in that project {x.hiddenTools === 1 ? 'is' : 'are'} not shown: LedgerLens only reads.</p> : null}
      {canManage ? (
        <div className="mt-4 flex flex-wrap gap-4 text-[13px] text-text-2">
          <button className="underline underline-offset-2" disabled={!!busy} onClick={() => void run('refresh', async () => { await api(`/api/firm/connections/${x.id}`, { method: 'PATCH', json: {} }); toast({ text: 'Up to date' }); })}>Refresh</button>
          <button className="underline underline-offset-2" onClick={() => setNewKey((v) => !v)}>Change key</button>
          <button className="underline underline-offset-2" disabled={!!busy} onClick={remove}>Disconnect</button>
        </div>
      ) : null}
    </Card>
  );
}
