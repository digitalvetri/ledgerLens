'use client';
import * as React from 'react';
import { KeyRound } from 'lucide-react';
import { Button, Card, Field, IconChip, Input, Switch, useToast } from '@ledgerlens/ui';
import { authClient } from '../../auth/ui/auth-client';

/** Change your own password (current password required). Optionally signs out every other device. */
export function ChangePasswordCard() {
  const toast = useToast();
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  const [others, setOthers] = React.useState(true);
  return (
    <Card className="p-6">
      <div className="mb-4 flex items-center gap-3">
        <IconChip icon={<KeyRound size={18} />} tone="indigo" />
        <div>
          <h2 className="text-[16px] font-semibold">Change password</h2>
          <p className="text-[13px] text-text-3">Use at least 10 characters. A passphrase is best.</p>
        </div>
      </div>
      <form
        className="grid gap-4 sm:grid-cols-2"
        onSubmit={async (e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const f = new FormData(form);
          const next = String(f.get('next'));
          if (next !== String(f.get('confirm'))) return setErr('The new passwords do not match.');
          setBusy(true);
          setErr(null);
          const r = await authClient.changePassword({ currentPassword: String(f.get('current')), newPassword: next, revokeOtherSessions: others });
          setBusy(false);
          if (r.error) return setErr(r.error.message ?? 'Could not change the password');
          form.reset();
          toast({ text: others ? 'Password changed — other devices were signed out' : 'Password changed' });
        }}
      >
        <div className="sm:col-span-2">
          <Field label="Current password" htmlFor="cp-current"><Input id="cp-current" name="current" type="password" autoComplete="current-password" required /></Field>
        </div>
        <Field label="New password" htmlFor="cp-next"><Input id="cp-next" name="next" type="password" minLength={10} autoComplete="new-password" required /></Field>
        <Field label="Confirm new password" htmlFor="cp-confirm"><Input id="cp-confirm" name="confirm" type="password" minLength={10} autoComplete="new-password" required /></Field>
        <div className="flex flex-wrap items-center justify-between gap-3 sm:col-span-2">
          <Switch id="cp-others" checked={others} onCheckedChange={setOthers} label="Sign out of all other devices" />
          <Button type="submit" variant="primary" loading={busy}>Update password</Button>
        </div>
        {err ? <p role="alert" className="text-sm text-bad sm:col-span-2">{err}</p> : null}
      </form>
    </Card>
  );
}
