'use client';
import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Badge, Button, Card, Field, Input, Select, useToast } from '@ledgerlens/ui';
import { ROLE_LABEL, type Role } from '../../shared/server/rbac';
import { api } from '../../shared/ui/fetch';

type Row = { id: string; role: Role; status: string; inviteEmail: string | null; name: string | null; email: string | null; isMe: boolean; twoFactor: boolean | null };

export function MembersView({ rows, canManage, isOwner }: { rows: Row[]; canManage: boolean; isOwner: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = React.useState(false);
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      toast({ text: ok });
      router.refresh();
    } catch (e) {
      toast({ text: (e as Error).message });
    }
  };
  return (
    <div className="grid items-start gap-4 lg:grid-cols-[1fr_360px]">
      <Card>
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <span className="font-semibold">Members <span className="num font-normal text-text-3">({rows.length})</span></span>
        </div>
        <ul className="divide-y divide-line">
          {rows.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
              <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-full bg-gold-tint text-[12px] font-semibold text-[var(--link)]">
                {(r.name ?? r.inviteEmail ?? '?').split(/[\s@]+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('')}
              </span>
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{r.name ?? r.inviteEmail}{r.isMe ? <span className="text-text-3"> (you)</span> : null}</div>
                <div className="truncate text-[13px] text-text-3">{r.email ?? r.inviteEmail}</div>
              </div>
              {r.status === 'invited' ? <Badge tone="info">Invited</Badge> : r.twoFactor ? <Badge tone="ok">2FA</Badge> : null}
              {canManage && !r.isMe && r.role !== 'owner' ? (
                <Select aria-label={`Role for ${r.email ?? r.inviteEmail}`} className="h-9 w-32 text-sm" value={r.role} onChange={(e) => {
                  const role = e.target.value;
                  if (role === 'owner' && !confirm('Transfer ownership? You will become an admin.')) return;
                  void run(() => api(`/api/members/${r.id}`, { method: 'PATCH', json: { role } }), 'Role updated');
                }}>
                  {(['viewer', 'staff', 'admin', ...(isOwner ? ['owner'] : [])] as Role[]).map((x) => <option key={x} value={x}>{ROLE_LABEL[x]}</option>)}
                </Select>
              ) : (
                <Badge>{ROLE_LABEL[r.role]}</Badge>
              )}
              {canManage && !r.isMe && r.role !== 'owner' ? (
                <Button size="sm" variant="ghost" onClick={() => confirm('Remove this member?') && void run(() => api(`/api/members/${r.id}`, { method: 'DELETE' }), 'Removed')}>Remove</Button>
              ) : null}
            </li>
          ))}
        </ul>
      </Card>
      {canManage ? (
        <div className="flex flex-col gap-4">
        <Card className="p-5">
          <form
            className="flex flex-col gap-4"
            onSubmit={async (e) => {
              e.preventDefault();
              const form = e.currentTarget;
              const f = new FormData(form);
              setBusy(true);
              await run(
                () => api('/api/members/create', { json: { name: f.get('name'), email: f.get('email'), role: f.get('role'), password: String(f.get('password') ?? '') } }),
                'Member account created — they can sign in now',
              );
              setBusy(false);
              form.reset();
            }}
          >
            <h2 className="text-[18px] font-semibold">Create a member account</h2>
            <p className="-mt-2 text-[13px] text-text-3">Active immediately for daily use in this organization. Leave the password empty to email them a link to set one.</p>
            <Field label="Full name" htmlFor="cm-name"><Input id="cm-name" name="name" required minLength={2} /></Field>
            <Field label="Email (login ID)" htmlFor="cm-email"><Input id="cm-email" name="email" type="email" required /></Field>
            <Field label="Password (optional)" htmlFor="cm-pw" hint="At least 10 characters."><Input id="cm-pw" name="password" type="password" minLength={10} autoComplete="new-password" /></Field>
            <Field label="Role" htmlFor="cm-role">
              <Select id="cm-role" name="role" defaultValue="staff">
                <option value="staff">Staff</option>
                <option value="viewer">Viewer</option>
                {isOwner ? <option value="admin">Admin</option> : null}
              </Select>
            </Field>
            <div className="flex justify-end"><Button type="submit" variant="primary" loading={busy}>Create account</Button></div>
          </form>
        </Card>
        <Card className="p-5">
          <form
            className="flex flex-col gap-4"
            onSubmit={async (e) => {
              e.preventDefault();
              const form = e.currentTarget;
              const f = new FormData(form);
              setBusy(true);
              await run(() => api('/api/members', { json: { email: f.get('email'), role: f.get('role') } }), 'Invite sent');
              setBusy(false);
              form.reset();
            }}
          >
            <h2 className="text-[18px] font-semibold">Or invite by email</h2>
            <Field label="Email" htmlFor="inv-email"><Input id="inv-email" name="email" type="email" required /></Field>
            <Field label="Role" htmlFor="inv-role" hint="Staff review, reconcile and export. Viewers are read-only.">
              <Select id="inv-role" name="role" defaultValue="staff">
                <option value="staff">Staff</option>
                <option value="viewer">Viewer</option>
                {isOwner ? <option value="admin">Admin</option> : null}
              </Select>
            </Field>
            <div className="flex justify-end"><Button type="submit" variant="secondary" loading={busy}>Send invite</Button></div>
          </form>
        </Card>
        </div>
      ) : null}
    </div>
  );
}
