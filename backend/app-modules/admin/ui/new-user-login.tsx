'use client';
import * as React from 'react';
import { useRouter } from 'next/navigation';
import { UserPlus } from 'lucide-react';
import { Button, Dialog, Field, Input, useToast } from '@ledgerlens/ui';
import { api } from '../../shared/ui/fetch';

/** Admin: create a User login — a business that keeps its own books (no accounting firm). */
export function NewUserLogin() {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}><UserPlus size={16} /> Create user login</Button>
      <Dialog open={open} onOpenChange={setOpen} title="Create user login" description="For a user who keeps their own books. They see only simple screens: Home, Send, Questions, Reports, Settings.">
        <form
          className="flex flex-col gap-4"
          onSubmit={async (e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            setErr(null);
            setBusy(true);
            try {
              const r = await api<{ id: string }>('/api/admin/user-logins', {
                json: { name: f.get('name'), email: f.get('email'), password: f.get('password'), businessName: f.get('business'), gstin: f.get('gstin'), anthropicKey: f.get('key') },
              });
              toast({ text: 'User login created' });
              setOpen(false);
              router.push(`/admin/firms/${r.id}`);
            } catch (x) {
              setErr((x as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          <Field label="Business name" htmlFor="bo-business"><Input id="bo-business" name="business" required minLength={2} autoFocus /></Field>
          <Field label="User name" htmlFor="bo-name"><Input id="bo-name" name="name" required minLength={2} /></Field>
          <Field label="Email (their login)" htmlFor="bo-email"><Input id="bo-email" name="email" type="email" required /></Field>
          <Field label="Password (at least 10 characters)" htmlFor="bo-password"><Input id="bo-password" name="password" type="text" required minLength={10} autoComplete="new-password" /></Field>
          <Field label="GSTIN (optional)" htmlFor="bo-gstin"><Input id="bo-gstin" name="gstin" className="uppercase" maxLength={15} /></Field>
          <Field label="AI key (optional, can be added later)" htmlFor="bo-key"><Input id="bo-key" name="key" type="password" autoComplete="off" /></Field>
          {err ? <p role="alert" className="text-sm text-bad">{err}</p> : null}
          <div className="flex justify-end"><Button type="submit" variant="primary" disabled={busy}>{busy ? 'Creating…' : 'Create login'}</Button></div>
        </form>
      </Dialog>
    </>
  );
}
