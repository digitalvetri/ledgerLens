'use client';
import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Button, Card, Dialog, Field, Input, useToast } from '@ledgerlens/ui';
import { api } from '../../shared/ui/fetch';

/** Block, password, sign out and delete for one User login. */
export function UserLoginActions({ firmId, userId, business, blocked, isSelf }: { firmId: string; userId: string | null; business: string; blocked: boolean; isSelf: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [dlg, setDlg] = React.useState<null | 'block' | 'delete'>(null);
  const [typed, setTyped] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const run = async (fn: () => Promise<unknown>, ok: string, then?: () => void) => {
    setBusy(true);
    try {
      await fn();
      toast({ text: ok });
      setDlg(null);
      if (then) then();
      else router.refresh();
    } catch (e) {
      toast({ text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };
  const act = (json: object, ok: string) => run(() => api(`/api/admin/user-logins/${firmId}`, { json }), ok);
  const account = (action: string, ok: string) => run(() => api(`/api/admin/users/${userId}`, { json: { action } }), ok);
  return (
    <>
      <Card className="flex flex-col gap-2 p-5">
        <h2 className="mb-1 text-[15px] font-semibold">Sign-in</h2>
        {userId ? (
          <>
            <Button variant="secondary" disabled={busy} onClick={() => account('send_reset', 'Password reset email sent')}>Email a password reset link</Button>
            <Button variant="secondary" disabled={busy || isSelf} onClick={() => account('revoke_sessions', 'Signed out everywhere')}>Sign out everywhere</Button>
            <Link href={`/admin/users/${userId}`} className="mt-1 text-[13px] font-medium text-gold-ink hover:underline">Change name, email or password</Link>
          </>
        ) : <p className="text-[13px] text-text-3">No one can sign in to this account.</p>}
      </Card>
      <Card className="flex flex-col gap-2 p-5">
        <h2 className="mb-1 text-[15px] font-semibold">Access</h2>
        {isSelf ? <p className="text-[13px] text-text-3">This is your own account.</p> : null}
        {blocked
          ? <Button variant="primary" disabled={busy || isSelf} onClick={() => act({ action: 'unblock' }, 'Account unblocked')}>Unblock account</Button>
          : <Button variant="danger" disabled={busy || isSelf} onClick={() => setDlg('block')}>Block account</Button>}
        <Button variant="danger" disabled={busy || isSelf} onClick={() => { setTyped(''); setDlg('delete'); }}>Delete account…</Button>
      </Card>
      <Dialog open={dlg === 'block'} onOpenChange={(o) => !o && setDlg(null)} title={`Block ${business}?`} description="They are signed out and cannot sign in, and nothing new is read. Their books are kept. You can unblock at any time.">
        <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void act({ action: 'block', reason: String(new FormData(e.currentTarget).get('reason') ?? '') }, 'Account blocked'); }}>
          <Field label="Reason (only admins see it)" htmlFor="ul-reason"><Input id="ul-reason" name="reason" maxLength={300} /></Field>
          <div className="flex justify-end"><Button type="submit" variant="danger" loading={busy}>Block account</Button></div>
        </form>
      </Dialog>
      <Dialog
        open={dlg === 'delete'}
        onOpenChange={(o) => !o && setDlg(null)}
        title={`Delete ${business}?`}
        description="Deletes the account, its books and every file they sent. This cannot be undone."
        footer={<Button variant="danger" loading={busy} disabled={typed.trim() !== business.trim()} onClick={() => run(() => api(`/api/admin/user-logins/${firmId}`, { method: 'DELETE', json: { confirmName: typed } }), 'Account deleted', () => router.push('/admin/user-logins/users'))}>Delete permanently</Button>}
      >
        <Field label={`Type “${business}” to confirm`} htmlFor="ul-del"><Input id="ul-del" value={typed} onChange={(e) => setTyped(e.target.value)} /></Field>
      </Dialog>
    </>
  );
}
