'use client';
import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Badge, Button, Card, CardHeader, Dialog, Field, Input, Select, useToast } from '@ledgerlens/ui';
import { istDate, istDateTime } from '../../shared/ui/format';
import { api } from '../../shared/ui/fetch';

type U = { id: string; name: string; email: string; role: string; approval: string; banned: boolean; banReason: string | null; banExpires: string | null; twoFactor: boolean; emailVerified: boolean; createdAt: string };
type M = { id: string; firmId: string; firmName: string; firmStatus: string; role: string; status: string };
type S = { id: string; createdAt: string; expiresAt: string; ip: string | null; ua: string | null };

export function UserDetail({ user: u, memberships, sessions, firms, isSelf }: { user: U; memberships: M[]; sessions: S[]; firms: { id: string; name: string }[]; isSelf: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [dlg, setDlg] = React.useState<null | 'ban' | 'password' | 'delete' | 'add'>(null);
  const [busy, setBusy] = React.useState(false);
  const act = async (body: Record<string, unknown>, ok: string) => {
    setBusy(true);
    try {
      await api(`/api/admin/users/${u.id}`, { json: body });
      toast({ text: ok });
      setDlg(null);
      router.refresh();
    } catch (e) {
      toast({ text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };
  const call = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      toast({ text: ok });
      router.refresh();
    } catch (e) {
      toast({ text: (e as Error).message });
    }
  };
  const active = memberships.filter((m) => m.status !== 'disabled');

  return (
    <>
      <div className="flex flex-wrap items-center gap-3 pb-5">
        <Link href="/admin/users" className="text-[13px] text-text-3 underline">Users</Link>
        <span className="text-text-3">/</span>
        <h1 className="text-[28px] font-semibold leading-[1.2] tracking-tight">{u.name}</h1>
        {u.role === 'admin' ? <Badge tone="info">Platform admin</Badge> : null}
        {u.banned ? <Badge tone="bad">Banned</Badge> : u.approval === 'pending' ? <Badge tone="warn">Waiting for approval</Badge> : u.approval === 'rejected' ? <Badge tone="bad">Rejected</Badge> : <Badge tone="ok">Active</Badge>}
        {isSelf ? <Badge>You</Badge> : null}
      </div>
      <div className="grid gap-4 lg:grid-cols-[1fr_380px]">
        <div className="flex flex-col gap-4">
          <Card className="p-5">
            <form
              className="grid gap-4 sm:grid-cols-2"
              onSubmit={(e) => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                void act({ action: 'update', name: f.get('name'), email: f.get('email') }, 'Profile saved');
              }}
            >
              <Field label="Name" htmlFor="u-name"><Input id="u-name" name="name" defaultValue={u.name} required /></Field>
              <Field label="Email (login ID)" htmlFor="u-email"><Input id="u-email" name="email" type="email" defaultValue={u.email} required /></Field>
              <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-[13px] text-text-3 sm:col-span-2">
                <span>Created {istDate(u.createdAt)}</span>
                <span>Email {u.emailVerified ? 'verified' : 'not verified'}</span>
                <span>2FA {u.twoFactor ? 'on' : 'off'}</span>
              </div>
              <div className="flex justify-end sm:col-span-2"><Button type="submit" variant="primary" loading={busy}>Save profile</Button></div>
            </form>
          </Card>

          <Card>
            <CardHeader title={`Firm memberships (${active.length})`} action={<Button size="sm" variant="secondary" onClick={() => setDlg('add')}>Add to firm</Button>} />
            {active.length ? (
              <ul className="divide-y divide-line">
                {active.map((m) => (
                  <li key={m.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                    <Link className="font-medium hover:underline" href={`/admin/firms/${m.firmId}`}>{m.firmName}</Link>
                    {m.firmStatus !== 'active' ? <Badge tone="bad">{m.firmStatus}</Badge> : null}
                    {m.status === 'invited' ? <Badge tone="info">Invited</Badge> : null}
                    <Select
                      aria-label={`Role in ${m.firmName}`}
                      className="ml-auto h-9 w-32 text-sm"
                      value={m.role}
                      onChange={(e) => call(() => api(`/api/admin/memberships/${m.id}`, { method: 'PATCH', json: { firmId: m.firmId, role: e.target.value } }), 'Role updated')}
                    >
                      <option value="owner">Owner</option>
                      <option value="admin">Admin</option>
                      <option value="staff">Staff</option>
                      <option value="viewer">Viewer</option>
                    </Select>
                    <Button size="sm" variant="ghost" onClick={() => confirm(`Remove ${u.name} from ${m.firmName}?`) && call(() => api(`/api/admin/memberships/${m.id}?firmId=${m.firmId}`, { method: 'DELETE' }), 'Removed from firm')}>Remove</Button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="px-4 py-6 text-sm text-text-3">Not a member of any firm.</p>
            )}
          </Card>

          <Card>
            <CardHeader title={`Active sessions (${sessions.length})`} action={sessions.length ? <Button size="sm" variant="secondary" onClick={() => act({ action: 'revoke_sessions' }, 'Signed out everywhere')}>Sign out everywhere</Button> : null} />
            {sessions.length ? (
              <ul className="divide-y divide-line text-[13px]">
                {sessions.map((s) => (
                  <li key={s.id} className="grid gap-x-4 gap-y-1 px-4 py-2.5 sm:grid-cols-[150px_minmax(0,220px)_minmax(0,1fr)]">
                    <span className="num text-text-2">{istDateTime(s.createdAt)}</span>
                    <span className="num truncate text-text-3" title={s.ip ?? undefined}>{s.ip ?? "—"}</span>
                    <span className="truncate text-text-3">{s.ua ?? ''}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="px-4 py-6 text-sm text-text-3">Not signed in anywhere.</p>
            )}
          </Card>
        </div>

        <div className="flex flex-col gap-4">
          {u.approval !== 'approved' ? (
            <Card accent className="flex flex-col gap-2 p-5">
              <h2 className="text-[15px] font-semibold text-gold-ink">{u.approval === 'rejected' ? 'Registration rejected' : 'Registration waiting for approval'}</h2>
              <p className="text-[13px] text-gold-ink/80">They can sign in but can’t use {`LedgerLens`} until approved.</p>
              <Button variant="primary" onClick={() => act({ action: 'approve' }, 'Approved — they have been emailed')}>Approve</Button>
              {u.approval === 'pending' ? <Button variant="ghost" onClick={() => act({ action: 'reject' }, 'Registration rejected')}>Reject</Button> : null}
            </Card>
          ) : null}
          <Card className="p-5">
            <h2 className="mb-3 text-[15px] font-semibold">Platform role</h2>
            <Select aria-label="Platform role" disabled={isSelf} value={u.role} onChange={(e) => act({ action: 'set_role', role: e.target.value }, 'Platform role updated')}>
              <option value="user">User</option>
              <option value="admin">Platform admin (can open /admin)</option>
            </Select>
            {isSelf ? <p className="mt-2 text-[12px] text-text-3">You can’t change your own role.</p> : null}
          </Card>
          <Card className="flex flex-col gap-2 p-5">
            <h2 className="mb-1 text-[15px] font-semibold">Password</h2>
            <Button variant="secondary" onClick={() => act({ action: 'send_reset' }, 'Password reset email sent')}>Email a reset link</Button>
            <Button variant="secondary" onClick={() => setDlg('password')}>Set a new password</Button>
          </Card>
          <Card className="flex flex-col gap-2 p-5">
            <h2 className="mb-1 text-[15px] font-semibold">Access</h2>
            {u.banned ? (
              <>
                <p className="text-[13px] text-bad">Banned{u.banReason ? `: ${u.banReason}` : ''}{u.banExpires ? ` · until ${istDate(u.banExpires)}` : ''}</p>
                <Button variant="secondary" onClick={() => act({ action: 'unban' }, 'User unbanned')}>Unban</Button>
              </>
            ) : (
              <Button variant="danger" disabled={isSelf} onClick={() => setDlg('ban')}>Ban user</Button>
            )}
            <Button variant="danger" disabled={isSelf} onClick={() => setDlg('delete')}>Delete user</Button>
          </Card>
        </div>
      </div>

      <Dialog open={dlg === 'ban'} onOpenChange={(o) => !o && setDlg(null)} title={`Ban ${u.name}?`} description="They are signed out everywhere and cannot sign in until unbanned.">
        <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); const days = Number(f.get('days')); void act({ action: 'ban', reason: String(f.get('reason') ?? ''), days: days || undefined }, 'User banned'); }}>
          <Field label="Reason (shown to admins)" htmlFor="b-reason"><Input id="b-reason" name="reason" /></Field>
          <Field label="Duration" htmlFor="b-days"><Select id="b-days" name="days" defaultValue=""><option value="">Until unbanned</option><option value="1">1 day</option><option value="7">7 days</option><option value="30">30 days</option></Select></Field>
          <div className="flex justify-end"><Button type="submit" variant="danger" loading={busy}>Ban user</Button></div>
        </form>
      </Dialog>
      <Dialog open={dlg === 'password'} onOpenChange={(o) => !o && setDlg(null)} title="Set a new password" description="Share it with the user securely. They can change it after signing in.">
        <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void act({ action: 'set_password', password: String(new FormData(e.currentTarget).get('password')) }, 'Password updated'); }}>
          <Field label="New password" htmlFor="p-new" hint="At least 10 characters."><Input id="p-new" name="password" type="password" minLength={10} required autoComplete="new-password" /></Field>
          <div className="flex justify-end"><Button type="submit" variant="primary" loading={busy}>Set password</Button></div>
        </form>
      </Dialog>
      <Dialog open={dlg === 'add'} onOpenChange={(o) => !o && setDlg(null)} title="Add to firm">
        <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); void call(() => api('/api/admin/memberships', { json: { firmId: f.get('firmId'), email: u.email, role: f.get('role') } }), 'Added to firm').then(() => setDlg(null)); }}>
          <Field label="Firm" htmlFor="a-firm"><Select id="a-firm" name="firmId" required>{firms.filter((f) => !active.some((m) => m.firmId === f.id)).map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</Select></Field>
          <Field label="Role" htmlFor="a-role"><Select id="a-role" name="role" defaultValue="staff"><option value="owner">Owner</option><option value="admin">Admin</option><option value="staff">Staff</option><option value="viewer">Viewer</option></Select></Field>
          <div className="flex justify-end"><Button type="submit" variant="primary">Add</Button></div>
        </form>
      </Dialog>
      <Dialog
        open={dlg === 'delete'}
        onOpenChange={(o) => !o && setDlg(null)}
        title={`Delete ${u.name}?`}
        description="Removes the account, its sessions and firm memberships. Ledger history keeps their name in audit entries. This cannot be undone."
        footer={
          <>
            <Button variant="ghost" onClick={() => setDlg(null)}>Cancel</Button>
            <Button variant="danger" loading={busy} onClick={async () => {
              setBusy(true);
              try {
                await api(`/api/admin/users/${u.id}`, { method: 'DELETE' });
                toast({ text: 'User deleted' });
                router.push('/admin/users');
              } catch (e) {
                toast({ text: (e as Error).message });
              } finally {
                setBusy(false);
              }
            }}>Delete permanently</Button>
          </>
        }
      />
    </>
  );
}
