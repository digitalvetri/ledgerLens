'use client';
import * as React from 'react';
import { Link2Off, Copy, RefreshCw, Mail, MessageCircle } from 'lucide-react';
import { Badge, Button, Dialog, Select, useToast } from '@ledgerlens/ui';
import { api } from '../../shared/ui/fetch';
import { istDateTime } from '../../shared/ui/format';

interface ClientLink { id: string; on: boolean; url: string | null; createdAt: string; views: number; lastViewedAt: string | null }

/** "Share with client": the client's one live link — Copy, Send email, Turn off link, New link. */
export function ShareWithClientDialog({ clientId, clientName, onClose }: { clientId: string; clientName: string; onClose: () => void }) {
  const toast = useToast();
  const [link, setLink] = React.useState<ClientLink | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [busy, setBusy] = React.useState<'new' | 'off' | 'email' | 'whatsapp' | null>(null);
  const [email, setEmail] = React.useState('');
  const [hasLogin, setHasLogin] = React.useState(false);
  const [hasBooks, setHasBooks] = React.useState(true);
  type Res = { link: ClientLink | null; hasLogin: boolean; hasBooks?: boolean; email?: string | null; emailed?: string | null; emailError?: string | null; whatsapped?: boolean };
  const say = React.useCallback((r: Res, done: string) => {
    if (r.emailError) toast({ text: r.emailError });
    else toast({ text: r.emailed ? `${done} — emailed to ${r.emailed}` : done });
  }, [toast]);
  const started = React.useRef(false);

  const act = React.useCallback(
    async (action: 'new' | 'off' | 'email' | 'whatsapp') => {
      setBusy(action);
      try {
        const r = await api<Res>(`/api/clients/${clientId}/share-link`, { json: { action } });
        setLink(r.link);
        setHasLogin(r.hasLogin);
        say(r, action === 'new' ? 'New link made — the old link no longer opens' : action === 'off' ? 'Link turned off — it no longer opens' : action === 'whatsapp' ? 'Link sent to the WhatsApp group' : 'Link sent');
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
        if (r.hasBooks === false) setHasBooks(false);
        else if (r.link) setLink(r.link);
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
      ) : !hasBooks ? (
        <div className="flex flex-col gap-4">
          <p className="text-sm text-text-2">
            No Books exist for <span className="font-medium text-text">{clientName}</span>. Create its Books first (Books → Companies); then the link can be shared, emailed or sent on WhatsApp.
          </p>
          <div className="flex justify-end">
            <Button variant="ghost" className="min-h-11" onClick={onClose}>Close</Button>
          </div>
        </div>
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
          {on ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" className="min-h-11" loading={busy === 'whatsapp'} disabled={!!busy} onClick={() => act('whatsapp')}>
                <MessageCircle size={15} /> Send on WhatsApp
              </Button>
              <span className="text-[12px] text-text-3">Sends the link to the client&apos;s WhatsApp group (never the password).</span>
            </div>
          ) : null}
          {on ? <LinkSchedule clientId={clientId} /> : null}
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

type Every = '' | '0' | '1' | '2' | '3' | '12';
interface Schedule { every: number | null; day: number; month: number | null; next: string | null; lastSent: string | null; lastError: string | null; hasGroup: boolean; hasBooks: boolean }
const dmy = (d: string) => d.split('-').reverse().join('-');
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const SMALL = 'h-9! text-[13px]!';

/** "Send automatically": the link goes to the client's WhatsApp group every week, month, 2 months, 3 months or year. */
function LinkSchedule({ clientId }: { clientId: string }) {
  const toast = useToast();
  const [s, setS] = React.useState<Schedule | null>(null);
  const [every, setEvery] = React.useState<Every>('');
  const [day, setDay] = React.useState(1);
  const [month, setMonth] = React.useState(4);
  const [saving, setSaving] = React.useState(false);
  const load = React.useCallback(async () => {
    const r = await api<Schedule>(`/api/clients/${clientId}/link-schedule`);
    setS(r);
    setEvery(r.every === null ? '' : (String(r.every) as Every));
    setDay(r.day);
    if (r.month) setMonth(r.month);
  }, [clientId]);
  React.useEffect(() => {
    load().catch((e) => toast({ text: (e as Error).message }));
  }, [load, toast]);
  if (!s) return null;
  const weekly = every === '0', yearly = every === '12';
  const dayOk = weekly ? Math.min(day, 7) : day;
  const dirty = (every === '' ? null : Number(every)) !== s.every || (every !== '' && (dayOk !== s.day || (yearly && month !== s.month)));
  function pick(v: Every) {
    setEvery(v);
    if (v === '0' && day > 7) setDay(1);
  }
  async function save() {
    setSaving(true);
    try {
      await api(`/api/clients/${clientId}/link-schedule`, { method: 'PUT', json: { every: every === '' ? null : Number(every), day: dayOk, month: yearly ? month : null } });
      await load();
      toast({ text: every ? 'Saved — the link will be sent on WhatsApp by itself' : 'Automatic sending turned off' });
    } catch (e) {
      toast({ text: (e as Error).message });
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className="flex flex-col gap-1.5 rounded-[var(--radius-md)] border border-line px-3 py-2">
      <span className="text-[13px] font-medium">Send automatically on WhatsApp</span>
      <div className="flex flex-wrap items-center gap-2">
        <Select aria-label="How often" className={`w-40 ${SMALL}`} value={every} onChange={(e) => pick(e.target.value as Every)}>
          <option value="">Off</option>
          <option value="0">Every week</option>
          <option value="1">Every month</option>
          <option value="2">Every 2 months</option>
          <option value="3">Every 3 months</option>
          <option value="12">Every year</option>
        </Select>
        {weekly ? (
          <>
            <span className="text-[13px] text-text-2">on</span>
            <Select aria-label="Weekday" className={`w-32 ${SMALL}`} value={String(dayOk)} onChange={(e) => setDay(Number(e.target.value))}>
              {WEEKDAYS.map((w, i) => <option key={w} value={i + 1}>{w}</option>)}
            </Select>
          </>
        ) : every ? (
          <>
            <span className="text-[13px] text-text-2">on day</span>
            <Select aria-label="Day of the month" className={`w-20 ${SMALL}`} value={String(day)} onChange={(e) => setDay(Number(e.target.value))}>
              {Array.from({ length: 31 }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1}</option>)}
            </Select>
            {yearly ? (
              <>
                <span className="text-[13px] text-text-2">of</span>
                <Select aria-label="Month" className={`w-32 ${SMALL}`} value={String(month)} onChange={(e) => setMonth(Number(e.target.value))}>
                  {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
                </Select>
              </>
            ) : null}
          </>
        ) : null}
        <Button variant="primary" size="sm" loading={saving} disabled={!dirty || saving} onClick={save}>Save</Button>
      </div>
      <p className="text-[12px] text-text-3">
        {s.every !== null && s.next ? <>Next: <span className="num">{dmy(s.next)}</span>, from 9 AM. </> : null}
        {s.lastSent ? <>Last sent <span className="num">{dmy(s.lastSent)}</span>. </> : null}
        {every && !weekly && day > 28 ? 'In shorter months it goes on the last day. ' : null}
        {!s.hasBooks ? 'This client has no Books yet: nothing is sent until Books are made. ' : null}
        {!s.hasGroup ? 'This client has no WhatsApp group mapped yet, so nothing can be sent. ' : null}
      </p>
      {s.lastError ? <p className="text-[12px] text-bad">Not sent {s.lastError}</p> : null}
    </div>
  );
}
