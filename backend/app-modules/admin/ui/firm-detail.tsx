'use client';
import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Badge, Button, Card, CardHeader, Dialog, Field, Input, Select, Stat, useToast } from '@ledgerlens/ui';
import { istDate } from '../../shared/ui/format';
import { api } from '../../shared/ui/fetch';

type F = { id: string; kind: string; name: string; slug: string; status: string; gstin: string | null; hasKey: boolean; keyHint: string | null; createdAt: string; captures: number; costUsd: number; wa: string };
type Mem = { id: string; role: string; status: string; userId: string | null; name: string; email: string; banned: boolean };

export function FirmDetail({ firm: f, members }: { firm: F; members: Mem[] }) {
  const router = useRouter();
  const toast = useToast();
  const [del, setDel] = React.useState(false);
  const [confirmName, setConfirmName] = React.useState('');
  const call = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      toast({ text: ok });
      router.refresh();
    } catch (e) {
      toast({ text: (e as Error).message });
    }
  };
  return (
    <>
      <div className="flex flex-wrap items-center gap-3 pb-5">
        <Link href="/admin/firms" className="text-[13px] text-text-3 underline">Organizations</Link>
        <span className="text-text-3">/</span>
        <h1 className="text-[28px] font-semibold leading-[1.2] tracking-tight">{f.name}</h1>
        <Badge tone={f.status === 'active' ? 'ok' : 'bad'}>{f.status}</Badge>
        <form action="/api/admin/impersonate" method="post" className="ml-auto">
          <input type="hidden" name="firmId" value={f.id} />
          <Button type="submit" variant="secondary" size="sm">View as (read-only)</Button>
        </form>
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Members" value={members.length} />
        <Stat label="AI key" value={f.hasKey ? 'Saved' : 'Missing'} sub={f.keyHint ?? (f.kind === 'user' ? 'save it once in Organizations → AI key for users' : 'firm adds it in Settings → API keys')} />
        <Stat label="Read this month" value={f.captures} sub={`≈ $${f.costUsd.toFixed(2)} on their key`} />
        <Stat label="WhatsApp" value={f.wa} sub="connected / total" />
      </div>
      <div className="mt-4 grid gap-4 lg:grid-cols-[1fr_360px]">
        <Card>
          <CardHeader title="Members" />
          <ul className="divide-y divide-line">
            {members.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <div className="min-w-0">
                  {m.userId ? <Link className="font-medium hover:underline" href={`/admin/users/${m.userId}`}>{m.name}</Link> : <span className="font-medium">{m.name}</span>}
                  <div className="text-[13px] text-text-3">{m.email}</div>
                </div>
                {m.status === 'invited' ? <Badge tone="info">Invited</Badge> : null}
                {m.banned ? <Badge tone="bad">Banned</Badge> : null}
                <Select aria-label={`Role for ${m.email}`} className="ml-auto h-9 w-32 text-sm" value={m.role} onChange={(e) => call(() => api(`/api/admin/memberships/${m.id}`, { method: 'PATCH', json: { firmId: f.id, role: e.target.value } }), 'Role updated')}>
                  <option value="owner">Owner</option>
                  <option value="admin">Admin</option>
                  <option value="staff">Staff</option>
                  <option value="viewer">Viewer</option>
                </Select>
                <Button size="sm" variant="ghost" onClick={() => confirm(`Remove ${m.name} from ${f.name}?`) && call(() => api(`/api/admin/memberships/${m.id}?firmId=${f.id}`, { method: 'DELETE' }), 'Member removed')}>Remove</Button>
              </li>
            ))}
          </ul>
          <form
            className="flex flex-wrap items-end gap-2 border-t border-line p-4"
            onSubmit={(e) => {
              e.preventDefault();
              const form = e.currentTarget;
              const d = new FormData(form);
              void call(() => api('/api/admin/memberships', { json: { firmId: f.id, email: d.get('email'), role: d.get('role') } }), 'Member added').then(() => form.reset());
            }}
          >
            <div className="min-w-56 flex-1"><Field label="Add existing user by email" htmlFor="am-email"><Input id="am-email" name="email" type="email" required /></Field></div>
            <Select aria-label="Role" name="role" defaultValue="staff" className="h-11 w-32"><option value="owner">Owner</option><option value="admin">Admin</option><option value="staff">Staff</option><option value="viewer">Viewer</option></Select>
            <Button type="submit" variant="primary">Add</Button>
          </form>
        </Card>
        <div className="flex flex-col gap-4">
          <Card className="p-5">
            <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void call(() => api(`/api/admin/firms/${f.id}`, { method: 'PATCH', json: { name: new FormData(e.currentTarget).get('name') } }), 'Firm renamed'); }}>
              <Field label="Firm name" htmlFor="f-name"><Input id="f-name" name="name" defaultValue={f.name} required /></Field>
              <p className="text-[13px] text-text-3">Created {istDate(f.createdAt)}{f.gstin ? ` · GSTIN ${f.gstin}` : ''}</p>
              <div className="flex justify-end"><Button type="submit" variant="secondary">Save</Button></div>
            </form>
          </Card>
          <Card className="flex flex-col gap-2 p-5">
            <h2 className="text-[15px] font-semibold">Licence</h2>
            <p className="text-[13px] text-text-2">Suspended firms keep capturing screenshots, but nothing is read until reactivated.</p>
            {f.status === 'suspended' ? (
              <Button variant="primary" onClick={() => call(() => api(`/api/admin/firms/${f.id}`, { method: 'PATCH', json: { status: 'active' } }), 'Licence reactivated')}>Reactivate</Button>
            ) : (
              <Button variant="danger" onClick={() => confirm(`Suspend ${f.name}?`) && call(() => api(`/api/admin/firms/${f.id}`, { method: 'PATCH', json: { status: 'suspended' } }), 'Licence suspended')}>Suspend licence</Button>
            )}
            <Button variant="danger" onClick={() => setDel(true)}>Delete firm…</Button>
          </Card>
        </div>
      </div>
      <Dialog
        open={del}
        onOpenChange={setDel}
        title={`Delete ${f.name}?`}
        description="Permanently deletes the firm, all its ledgers, screenshots, statements and exports. User accounts are kept. This cannot be undone."
        footer={
          <Button variant="danger" disabled={confirmName.trim() !== f.name} onClick={async () => {
            try {
              await api(`/api/admin/firms/${f.id}`, { method: 'DELETE', json: { confirmName } });
              toast({ text: 'Firm deleted' });
              router.push('/admin/firms');
            } catch (e) {
              toast({ text: (e as Error).message });
            }
          }}>Delete permanently</Button>
        }
      >
        <Field label={`Type “${f.name}” to confirm`} htmlFor="del-name"><Input id="del-name" value={confirmName} onChange={(e) => setConfirmName(e.target.value)} /></Field>
      </Dialog>
    </>
  );
}
