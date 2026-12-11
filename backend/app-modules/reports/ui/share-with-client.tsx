'use client';
import * as React from 'react';
import { Link2Off, Copy, RefreshCw, Mail } from 'lucide-react';
import { Badge, Button, Dialog, useToast } from '@ledgerlens/ui';
import { api } from '../../shared/ui/fetch';
import { istDateTime } from '../../shared/ui/format';

interface ClientLink { id: string; on: boolean; url: string | null; createdAt: string; views: number; lastViewedAt: string | null }

/** "Share with client": the client's one live link — Copy, Send email, Turn off link, New link. */
export function ShareWithClientDialog({ clientId, clientName, onClose }: { clientId: string; clientName: string; onClose: () => void }) {
  const toast = useToast();
  const [link, setLink] = React.useState<ClientLink | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [busy, setBusy] = React.useState<'new' | 'off' | 'email' | null>(null);
  const [email, setEmail] = React.useState('');
  const [hasLogin, setHasLogin] = React.useState(false);
  type Res = { link: ClientLink | null; hasLogin: boolean; email?: string | null; emailed?: string | null; emailError?: string | null };
  const say = React.useCallback((r: Res, done: string) => {
    if (r.emailError) toast({ text: r.emailError });
    else toast({ text: r.emailed ? `${done} — emailed to ${r.emailed}` : done });
  }, [toast]);
  const started = React.useRef(false);

  const act = React.useCallback(
    async (action: 'new' | 'off' | 'email') => {
      setBusy(action);
      try {
        const r = await api<Res>(`/api/clients/${clientId}/share-link`, { json: { action } });
        setLink(r.link);
        setHasLogin(r.hasLogin);
        say(r, action === 'new' ? 'New link made — the old link no longer opens' : action === 'off' ? 'Link turned off — it no longer opens' : 'Link sent');
      } catch (e) {
        toast({ text: (e as Error).message });
      } finally {
        setBusy(null);
      }
    },
    [clientId, toast, say],
  );

  React.useEffect(() => {
    if (started.current) return;
    started.current = true;
    (async () => {
      try {
        const r = await api<Res>(`/api/clients/${clientId}/share-link`);
        setEmail(r.email ?? '');
        setHasLogin(r.hasLogin);
        if (r.link) setLink(r.link);
        else {
          // First share for this client: make the link straight away (nothing is emailed).
          const n = await api<Res>(`/api/clients/${clientId}/share-link`, { json: { action: 'new' } });
          setLink(n.link);
        }
      } catch (e) {
        toast({ text: (e as Error).message });
      } finally {
        setLoading(false);
      }
    })();
  }, [clientId, toast]);

  const on = !!link?.on && !!link.url;

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()} title="Share report with client">
      {loading ? (
        <p className="py-6 text-center text-sm text-text-3">Loading…</p>
      ) : (
        <div className="flex flex-col gap-4">
          <div><Badge tone={on ? 'ok' : 'neutral'}>{on ? 'On' : 'Off'}</Badge></div>
          <p className="text-sm text-text-2">
            {on ? (
              <>
                <span className="font-medium text-text">{clientName}</span> can open this link any time{hasLogin ? ' with the username and password set in Clients → Settings' : ', without logging in,'} to see their bank transactions and which ones still need proof. It always shows the latest numbers, and they can change the period. The link stops working if you turn it off or make a new link.
              </>
            ) : (
              <>The link for <span className="font-medium text-text">{clientName}</span> is turned off — it no longer opens. Make a new link to share again.</>
            )}
          </p>
          {on ? (
            <div className="flex items-center gap-2">
              <input readOnly value={link!.url!} aria-label="Client link" onFocus={(e) => e.currentTarget.select()} className="num h-11 min-w-0 flex-1 rounded-[var(--radius-md)] border border-line bg-surface-2 px-3 text-[13px] text-text" />
              <Button
                variant="primary"
                className="min-h-11"
                onClick={async () => {
                  await navigator.clipboard.writeText(link!.url!);
                  toast({ text: 'Link copied' });
                }}
              >
                <Copy size={15} /> Copy
              </Button>
            </div>
          ) : null}
          {on ? (
            <form className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); void act('email'); }}>
              <input readOnly value={email} placeholder="Add the email in Clients → Settings" aria-label="Client's email" className="h-11 min-w-0 flex-1 rounded-[var(--radius-md)] border border-line bg-surface-2 px-3 text-[13px] text-text" />
              <Button type="submit" variant="primary" className="min-h-11" loading={busy === 'email'} disabled={!!busy || !email}>
                <Mail size={15} /> Send email
              </Button>
            </form>
          ) : null}
          <p className="text-[12px] text-text-3">
            {hasLogin ? <>The email includes the link, username and password. It is sent only when you click Send email.</> : <>No login is set, so anyone with the link can open it. Set a username and password in Clients → Settings.</>}
          </p>
          {link && on ? (
            <p className="text-[12px] text-text-3">
              Created <span className="num">{istDateTime(link.createdAt)}</span> · {link.views ? `Opened ${link.views} time${link.views === 1 ? '' : 's'}${link.lastViewedAt ? `, last ${istDateTime(link.lastViewedAt)}` : ''}` : 'Not opened yet'}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2 border-t border-line pt-4">
            {on ? (
              <Button variant="secondary" className="min-h-11" loading={busy === 'off'} disabled={!!busy} onClick={() => act('off')}>
                <Link2Off size={15} /> Turn off link
              </Button>
            ) : null}
            <Button variant="secondary" className="min-h-11" loading={busy === 'new'} disabled={!!busy} onClick={() => act('new')}>
              <RefreshCw size={15} /> New link
            </Button>
          </div>
          <div className="flex justify-end">
            <Button variant="ghost" className="min-h-11" disabled={!!busy} onClick={onClose}>Close</Button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
