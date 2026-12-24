'use client';
import * as React from 'react';
import { MessageCircle } from 'lucide-react';
import { Badge, Button, Card, Dialog, IconChip, Input, QRPanel, useToast } from '@ledgerlens/ui';
import { api } from '../../shared/ui/fetch';
import { maskPhone } from '../../shared/ui/format';
import { useLive } from '../../shared/ui/shell/live';

type Status = 'pending_qr' | 'connected' | 'disconnected' | 'banned';
type Conn = { id: string; status: Status; phoneNumber: string | null; qr: string | null };
type Group = { jid: string; name: string };

/** User login · Settings: link their WhatsApp by QR, then pick the one group whose messages go into their books. */
export function WhatsappCard({ initial }: { initial: { conn: Conn | null; group: Group | null } }) {
  const toast = useToast();
  const [conn, setConn] = React.useState<Conn | null>(initial.conn);
  const [group, setGroup] = React.useState<Group | null>(initial.group);
  const [groups, setGroups] = React.useState<Group[] | null>(null);
  const [find, setFind] = React.useState('');
  const [picking, setPicking] = React.useState(!initial.group);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [err, setErr] = React.useState<string | null>(null);
  const [asking, setAsking] = React.useState(false);
  const status = conn?.status;
  const id = conn?.id;

  useLive((e) => {
    if (e.type !== 'wa' || e.connectionId !== id) return;
    setConn((c) => (c ? { ...c, status: e.status as Status, qr: e.status === 'pending_qr' ? (e.qr ?? c.qr) : null, phoneNumber: e.phone ?? c.phoneNumber } : c));
  });
  // While waiting for the scan, also ask every 5 seconds: the live connection may be blocked.
  React.useEffect(() => {
    if (status !== 'pending_qr' || !id) return;
    const t = setInterval(async () => {
      const r = await api<Conn>(`/api/wa/connections/${id}`).catch(() => null);
      if (r) setConn((c) => (c?.id === id ? { ...c, status: r.status, phoneNumber: r.phoneNumber ?? c.phoneNumber, qr: r.status === 'pending_qr' ? (r.qr ?? c.qr) : null } : c));
    }, 5000);
    return () => clearInterval(t);
  }, [status, id]);

  const run = React.useCallback(async (what: string, fn: () => Promise<void>) => {
    setBusy(what);
    setErr(null);
    try {
      await fn();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  }, []);
  const alive = React.useRef(true);
  React.useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);
  // A number in many groups takes over a minute: null means still coming, so ask again.
  const loadGroups = React.useCallback(
    (fresh = false) =>
      run('groups', async () => {
        let got = (await api<{ groups: Group[] | null }>(`/api/my/whatsapp${fresh ? '?fresh=1' : ''}`)).groups;
        while (!got && alive.current) got = (await api<{ groups: Group[] | null }>('/api/my/whatsapp')).groups;
        if (got) setGroups(got);
      }),
    [run],
  );
  React.useEffect(() => {
    if (status === 'connected' && picking) void loadGroups();
  }, [status, picking, loadGroups]);

  const connect = () =>
    run('connect', async () => {
      if (conn && conn.status !== 'banned') {
        const r = await api<{ qr: string | null; status: Status }>(`/api/wa/connections/${conn.id}/qr`, { method: 'POST' });
        setConn({ ...conn, status: r.status, qr: r.qr });
      } else {
        const r = await api<{ connection: { id: string; status: Status; qr: string | null } }>('/api/wa/connections', { method: 'POST' });
        setConn({ ...r.connection, phoneNumber: null });
      }
    });
  const disconnect = () =>
    run('disconnect', async () => {
      if (!conn) return;
      await api(`/api/wa/connections/${conn.id}`, { method: 'DELETE' });
      setConn({ ...conn, status: 'disconnected', qr: null });
      setGroups(null);
      setAsking(false);
    });
  const pick = (g: Group) =>
    run(g.jid, async () => {
      setGroup((await api<{ group: Group }>('/api/my/whatsapp', { method: 'PUT', json: { jid: g.jid } })).group);
      setPicking(false);
      setFind('');
      toast({ text: `Reading “${g.name}” from now on` });
    });

  const shown = (groups ?? []).filter((g) => g.name.toLowerCase().includes(find.trim().toLowerCase()));
  return (
    <Card className="p-6">
      <div className="mb-4 flex items-center gap-3">
        <IconChip icon={<MessageCircle size={18} />} tone="indigo" />
        <div className="min-w-0 flex-1">
          <h2 className="text-[16px] font-semibold">Connect WhatsApp</h2>
          <p className="text-[13px] text-text-3">Send bills in one WhatsApp group and they go into your books.</p>
        </div>
        {status === 'connected' ? <Badge tone="ok">Connected</Badge> : null}
      </div>

      {status === 'connected' ? (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <span className="num">{maskPhone(conn!.phoneNumber) || 'Your number'}</span>
            <Button size="sm" variant="ghost" onClick={() => setAsking(true)}>Disconnect</Button>
          </div>
          {!picking && group ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-line bg-surface-2 px-4 py-3 text-sm">
              <span className="min-w-0 break-words">Reading: <b>{group.name}</b></span>
              <Button size="sm" variant="secondary" onClick={() => setPicking(true)}>Change group</Button>
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              <p className="text-sm text-text-2">Pick the group for your bills. Everything anyone sends in it is read, so use a group only for bills. You can make a new one in WhatsApp, then press Refresh.</p>
              <div className="flex gap-2">
                <Input aria-label="Find a group" placeholder="Find a group" value={find} onChange={(e) => setFind(e.target.value)} />
                <Button variant="secondary" onClick={() => loadGroups(true)} loading={busy === 'groups'} disabled={!!busy}>Refresh</Button>
              </div>
              {groups === null ? (
                busy === 'groups' ? <p role="status" className="text-sm text-text-3">Getting your groups… This can take a minute or two if you are in many groups.</p> : null
              ) : shown.length ? (
                <ul className="max-h-64 divide-y divide-line overflow-y-auto rounded-[var(--radius-sm)] border border-line">
                  {shown.map((g) => (
                    <li key={g.jid} className="flex items-center justify-between gap-3 px-4 py-2 text-sm">
                      <span className="min-w-0 break-words">{g.name}</span>
                      {g.jid === group?.jid ? <Badge tone="ok">Reading</Badge> : <Button size="sm" variant="secondary" aria-label={`Use ${g.name}`} onClick={() => pick(g)} loading={busy === g.jid} disabled={!!busy}>Use</Button>}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-text-3">{groups.length ? 'No group with that name.' : 'No groups found on this number yet. Make one in WhatsApp, then press Refresh.'}</p>
              )}
              {group ? <div><Button size="sm" variant="ghost" onClick={() => setPicking(false)}>Keep “{group.name}”</Button></div> : null}
            </div>
          )}
        </div>
      ) : status === 'pending_qr' ? (
        <div className="flex flex-col gap-4">
          <ol className="flex list-decimal flex-col gap-1 pl-5 text-sm text-text-2">
            <li>Open WhatsApp on your phone.</li>
            <li>Go to Linked devices → Link a device.</li>
            <li>Scan this code.</li>
          </ol>
          <QRPanel qr={conn!.qr} status="Waiting for scan…" hint={
            <div className="flex gap-2">
              <Button size="sm" variant="secondary" onClick={connect} loading={busy === 'connect'} disabled={!!busy}>New code</Button>
              <Button size="sm" variant="ghost" onClick={disconnect} loading={busy === 'disconnect'} disabled={!!busy}>Cancel</Button>
            </div>
          } />
        </div>
      ) : (
        <div className="flex flex-col items-start gap-3">
          <p className="text-sm text-text-2">
            {status === 'banned' ? 'WhatsApp has restricted this number. Connect another number.' : conn?.phoneNumber ? 'WhatsApp is disconnected. Messages are not being read.' : 'Scan a code with your phone, then pick one group. Only that group is read, never your personal chats.'}
          </p>
          <Button variant="primary" onClick={connect} loading={busy === 'connect'} disabled={!!busy}>{conn?.phoneNumber && status !== 'banned' ? 'Connect again' : 'Connect WhatsApp'}</Button>
          <p className="text-[13px] text-text-3">This links like WhatsApp Web, not through WhatsApp’s official business service, so WhatsApp could restrict the number. A spare number is safest.</p>
        </div>
      )}
      {err ? <p role="alert" className="mt-3 text-sm text-bad">{err}</p> : null}

      <Dialog open={asking} onOpenChange={setAsking} title="Disconnect WhatsApp?"
        footer={<><Button variant="ghost" onClick={() => setAsking(false)} disabled={!!busy}>Cancel</Button><Button variant="danger" onClick={disconnect} loading={busy === 'disconnect'} disabled={!!busy}>Disconnect</Button></>}>
        <p className="text-sm text-text-2">New messages will not be read until you connect again. What is already in your books stays.</p>
      </Dialog>
    </Card>
  );
}
