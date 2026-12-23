'use client';
import * as React from 'react';
import { useRouter } from 'next/navigation';
import { KeyRound } from 'lucide-react';
import { Button, Dialog, Field, Input, useToast } from '@ledgerlens/ui';
import { api } from '../../shared/ui/fetch';

/** Admin: the one AI key every User login shares. */
export function UserAiKey({ hint }: { hint: string | null }) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}><KeyRound size={16} /> AI key for users</Button>
      <Dialog open={open} onOpenChange={setOpen} title="AI key for users" description="One key for every User login, new ones too. Companies use their own key.">
        <form
          className="flex flex-col gap-4"
          onSubmit={async (e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            setErr(null);
            setBusy(true);
            try {
              await api('/api/admin/user-ai-key', { method: 'PUT', json: { anthropicKey: f.get('key') } });
              toast({ text: 'AI key saved for all users' });
              setOpen(false);
              router.refresh();
            } catch (x) {
              setErr((x as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          <p className="text-sm text-text-2">{hint ? `Saved: ${hint}. A new key replaces it for everyone.` : 'No key saved yet, so reading is paused for users without one.'}</p>
          <Field label="Anthropic API key" htmlFor="uk-key"><Input id="uk-key" name="key" type="password" autoComplete="off" required /></Field>
          {err ? <p role="alert" className="text-sm text-bad">{err}</p> : null}
          <div className="flex justify-end"><Button type="submit" variant="primary" disabled={busy}>{busy ? 'Checking…' : 'Save key'}</Button></div>
        </form>
      </Dialog>
    </>
  );
}
