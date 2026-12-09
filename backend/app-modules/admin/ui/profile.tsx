'use client';
import * as React from 'react';
import { useRouter } from 'next/navigation';
import { LogOut, UserRound } from 'lucide-react';
import { Badge, Button, Card, Field, IconChip, Input, useToast } from '@ledgerlens/ui';
import { authClient } from '../../auth/ui/auth-client';
import { signOutAndLeave } from '../../shared/ui/shell/side-nav';

export function AccountProfile({ name, email }: { name: string; email: string }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = React.useState(false);
  return (
    <Card className="p-6">
      <div className="mb-4 flex items-center gap-3">
        <IconChip icon={<UserRound size={18} />} tone="sky" />
        <div className="min-w-0">
          <h2 className="text-[16px] font-semibold">Profile</h2>
          <p className="truncate text-[13px] text-text-3">{email} <Badge tone="info" className="ml-1">Super admin</Badge></p>
        </div>
      </div>
      <form
        className="flex flex-col gap-4"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          const r = await authClient.updateUser({ name: String(new FormData(e.currentTarget).get('name')) });
          setBusy(false);
          if (r.error) toast({ text: r.error.message ?? 'Could not save' });
          else {
            toast({ text: 'Profile saved' });
            router.refresh();
          }
        }}
      >
        <Field label="Display name" htmlFor="ap-name"><Input id="ap-name" name="name" defaultValue={name} required minLength={2} /></Field>
        <Field label="Email (login ID)" htmlFor="ap-email" hint="Login emails are changed from Users by another super admin."><Input id="ap-email" value={email} readOnly disabled /></Field>
        <div className="flex flex-wrap justify-between gap-2">
          <div className="flex gap-2">
            <Button type="button" variant="secondary" onClick={async () => { await authClient.revokeOtherSessions(); toast({ text: 'Signed out of all other devices' }); }}>Sign out other devices</Button>
            <Button type="button" variant="danger" onClick={signOutAndLeave}><LogOut size={15} /> Log out</Button>
          </div>
          <Button type="submit" variant="primary" loading={busy}>Save</Button>
        </div>
      </form>
    </Card>
  );
}
