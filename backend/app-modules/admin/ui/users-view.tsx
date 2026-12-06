'use client';
import * as React from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { Plus, Search } from 'lucide-react';
import { Badge, Button, Card, Dialog, EmptyState, Field, Input, Select, useToast } from '@ledgerlens/ui';
import { istDate } from '../../shared/ui/format';
import { api } from '../../shared/ui/fetch';

type Row = { id: string; name: string; email: string; role: string | null; approval: string; banned: boolean | null; banReason: string | null; twoFactor: boolean | null; emailVerified: boolean; createdAt: string; firmCount: number; firmNames: string };

export function UsersView({ rows, q, filter, firms }: { rows: Row[]; q: string; filter: string; firms: { id: string; name: string }[] }) {
  const router = useRouter();
  const path = usePathname();
  const [query, setQuery] = React.useState(q);
  const [open, setOpen] = React.useState(false);
  const go = (next: { q?: string; filter?: string }) => {
    const sp = new URLSearchParams({ ...(q ? { q } : {}), ...(filter ? { filter } : {}) });
    for (const [k, v] of Object.entries(next)) {
      if (v) sp.set(k, v);
      else sp.delete(k);
    }
    router.push(`${path}?${sp.toString()}`);
  };
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 pb-5">
        <h1 className="mr-2 text-[28px] font-semibold leading-[1.2] tracking-tight">Users <span className="num text-[15px] font-normal text-text-3">({rows.length})</span></h1>
        <form className="relative" onSubmit={(e) => { e.preventDefault(); go({ q: query }); }}>
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-3" aria-hidden />
          <Input aria-label="Search users" placeholder="Search name or email" className="h-9 w-64 pl-8 text-sm" value={query} onChange={(e) => setQuery(e.target.value)} />
        </form>
        <Select aria-label="Filter" className="h-9 w-40 text-sm" value={filter} onChange={(e) => go({ filter: e.target.value })}>
          <option value="">All users</option>
          <option value="pending">Waiting for approval</option>
          <option value="admins">Platform admins</option>
          <option value="banned">Banned</option>
          <option value="no_firm">Not in any firm</option>
        </Select>
        <Button className="ml-auto" variant="primary" onClick={() => setOpen(true)}><Plus size={16} /> New user</Button>
      </div>
      <Card className="overflow-x-auto">
        {rows.length ? (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-line bg-surface-2 text-left">
                {['User', 'Platform role', 'Status', 'Firms', '2FA', 'Created'].map((h) => <th key={h} className="micro px-4 py-2.5 font-medium">{h}</th>)}
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((u) => (
                <tr key={u.id} className="hover:bg-surface-2">
                  <td className="px-4 py-3">
                    <Link className="font-medium hover:underline" href={`/admin/users/${u.id}`}>{u.name}</Link>
                    <div className="text-[13px] text-text-3">{u.email}</div>
                  </td>
                  <td className="px-4 py-3">{u.role === 'admin' ? <Badge tone="info">Admin</Badge> : <span className="text-text-3">User</span>}</td>
                  <td className="px-4 py-3">
                    {u.banned ? <Badge tone="bad">Banned</Badge> : u.approval === 'pending' ? <ApproveButtons id={u.id} /> : u.approval === 'rejected' ? <Badge tone="bad">Rejected</Badge> : <Badge tone="ok">Active</Badge>}
                  </td>
                  <td className="max-w-64 truncate px-4 py-3 text-text-2" title={u.firmNames}>{u.firmCount ? `${u.firmCount} · ${u.firmNames}` : <span className="text-text-3">—</span>}</td>
                  <td className="px-4 py-3">{u.twoFactor ? 'On' : <span className="text-text-3">Off</span>}</td>
                  <td className="num px-4 py-3 text-text-2">{istDate(u.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <EmptyState title="No users found" body="Try a different search or filter." />
        )}
      </Card>
      <NewUserDialog open={open} onOpenChange={setOpen} firms={firms} />
    </>
  );
}

export function ApproveButtons({ id, approveOnly }: { id: string; approveOnly?: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const go = async (action: 'approve' | 'reject') => {
    try {
      await api(`/api/admin/users/${id}`, { json: { action } });
      toast({ text: action === 'approve' ? 'Approved — they have been emailed' : 'Registration rejected' });
      router.refresh();
    } catch (e) {
      toast({ text: (e as Error).message });
    }
  };
  return (
    <span className="inline-flex items-center gap-1.5">
      {approveOnly ? <Badge tone="bad">Rejected</Badge> : <Badge tone="warn">Pending</Badge>}
      <Button size="sm" variant="primary" onClick={() => go('approve')}>Approve</Button>
      {approveOnly ? null : <Button size="sm" variant="ghost" onClick={() => go('reject')}>Reject</Button>}
    </span>
  );
}

function NewUserDialog({ open, onOpenChange, firms }: { open: boolean; onOpenChange: (o: boolean) => void; firms: { id: string; name: string }[] }) {
  const router = useRouter();
  const toast = useToast();
  const [err, setErr] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [firmId, setFirmId] = React.useState('');
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    setErr(null);
    try {
      const r = await api<{ id: string; setupEmailSent: boolean }>('/api/admin/users', {
        json: { name: f.get('name'), email: f.get('email'), password: String(f.get('password') ?? ''), platformRole: f.get('platformRole'), firmId, firmRole: f.get('firmRole') ?? 'staff' },
      });
      toast({ text: r.setupEmailSent ? 'User created — a link to set their password was emailed' : 'User created' });
      onOpenChange(false);
      router.push(`/admin/users/${r.id}`);
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="New user" description="Leave the password empty to email them a link to choose their own.">
      <form onSubmit={submit} className="flex flex-col gap-4">
        <Field label="Full name" htmlFor="nu-name"><Input id="nu-name" name="name" required minLength={2} autoFocus /></Field>
        <Field label="Email" htmlFor="nu-email"><Input id="nu-email" name="email" type="email" required /></Field>
        <Field label="Password (optional)" htmlFor="nu-pw" hint="At least 10 characters. Share it securely, or leave empty."><Input id="nu-pw" name="password" type="password" minLength={10} autoComplete="new-password" /></Field>
        <Field label="Platform role" htmlFor="nu-role" hint="Admins can open this admin area. Most people are users.">
          <Select id="nu-role" name="platformRole" defaultValue="user"><option value="user">User</option><option value="admin">Platform admin</option></Select>
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Add to firm (optional)" htmlFor="nu-firm">
            <Select id="nu-firm" value={firmId} onChange={(e) => setFirmId(e.target.value)}><option value="">— None —</option>{firms.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</Select>
          </Field>
          <Field label="Firm role" htmlFor="nu-frole">
            <Select id="nu-frole" name="firmRole" defaultValue="staff" disabled={!firmId}><option value="owner">Owner</option><option value="admin">Admin</option><option value="staff">Staff</option><option value="viewer">Viewer</option></Select>
          </Field>
        </div>
        {err ? <p role="alert" className="text-sm text-bad">{err}</p> : null}
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button type="submit" variant="primary" loading={busy}>Create user</Button></div>
      </form>
    </Dialog>
  );
}
