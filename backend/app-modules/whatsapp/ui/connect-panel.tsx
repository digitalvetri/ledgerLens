'use client';
import * as React from 'react';
import Link from 'next/link';
import { Info } from 'lucide-react';
import { Badge, Button, Card, Dialog, QRPanel, useToast } from '@ledgerlens/ui';
import { useLive } from '../../shared/ui/shell/live';
import { api } from '../../shared/ui/fetch';
import { maskPhone } from '../../shared/ui/format';

export interface Conn {
  id: string;
  status: 'pending_qr' | 'connected' | 'disconnected' | 'banned';
  phoneNumber: string | null;
  lastSeenAt: string | null;
  qr: string | null;
}

function ago(iso: string | null) {
  if (!iso) return 'never';
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
}

export const RISK_NOTE =
  'LedgerLens connects as a WhatsApp linked device. This is not Meta’s official Business API; WhatsApp may restrict or ban the linked number. Always use a dedicated number — never a personal or primary business number. If a number is banned, link a new one and add it to the same groups: existing groups re-map automatically and no history is lost.';

/** §14.3 Connect a dedicated WhatsApp number. Live QR via SSE (QRCODE_UPDATED) with polling fallback. */
export function ConnectPanel({ initial, canManage, onConnected, primaryNext }: { initial: Conn | null; canManage: boolean; onConnected?: () => void; primaryNext?: React.ReactNode }) {
  const toast = useToast();
  const [conn, setConn] = React.useState<Conn | null>(initial);
  const [busy, setBusy] = React.useState(false);
  const [risk, setRisk] = React.useState(false);

  useLive((e) => {
    if (e.type !== 'wa' || (conn && e.connectionId !== conn.id)) return;
    setConn((c) => (c ? { ...c, status: e.status as Conn['status'], qr: e.qr ?? (e.status === 'pending_qr' ? c.qr : null), phoneNumber: e.phone ?? c.phoneNumber, lastSeenAt: e.status === 'connected' ? new Date().toISOString() : c.lastSeenAt } : c));
    if (e.status === 'connected') onConnected?.();
  });
  // Fallback poll while waiting for a scan (SSE may be blocked by a proxy).
  React.useEffect(() => {
    if (conn?.status !== 'pending_qr') return;
    const t = setInterval(async () => {
      const r = await api<Conn>(`/api/wa/connections/${conn.id}`).catch(() => null);
      if (r) {
        setConn((c) => (c ? { ...c, ...r, qr: r.qr ?? c.qr } : c));
        if (r.status === 'connected') onConnected?.();
      }
    }, 5000);
    return () => clearInterval(t);
  }, [conn?.status, conn?.id, onConnected]);

  async function start() {
    setBusy(true);
    try {
      const r = await api<{ connection: Conn }>('/api/wa/connections', { method: 'POST' });
      setConn({ ...r.connection, phoneNumber: null, lastSeenAt: null });
    } catch (e) {
      toast({ text: (e as Error).message, tone: 'bad' });
    } finally {
      setBusy(false);
    }
  }
  async function refreshQr() {
    // Each call re-pairs from scratch (see the qr route); never let clicks overlap.
    if (!conn || busy) return;
    setBusy(true);
    try {
      const r = await api<{ qr: string | null; status: Conn['status'] }>(`/api/wa/connections/${conn.id}/qr`, { method: 'POST' }).catch((e) => (toast({ text: e.message }), null));
      if (r) setConn({ ...conn, status: r.status, qr: r.qr });
      if (r?.status === 'connected') onConnected?.();
    } finally {
      setBusy(false);
    }
  }
  async function disconnect() {
    if (!conn || !confirm('Disconnect this number? Capture stops until you reconnect.')) return;
    await api(`/api/wa/connections/${conn.id}`, { method: 'DELETE' });
    setConn({ ...conn, status: 'disconnected', qr: null });
  }

  const connected = conn?.status === 'connected';
  return (
    <Card className="overflow-hidden">
      <div className="border-b border-line px-5 py-4">
        <h2 className="text-lg font-semibold">Connect a dedicated WhatsApp number</h2>
      </div>
      <div className="grid gap-6 p-5 md:grid-cols-[minmax(0,320px)_1fr]">
        <div>
          {connected ? (
            <div className="flex flex-col gap-3 rounded-[var(--radius)] border border-line bg-surface-2 p-5">
              <Badge tone="ok">● Connected</Badge>
              <div className="num text-lg">{maskPhone(conn.phoneNumber)}</div>
              <div className="text-[13px] text-text-3">Last seen {ago(conn.lastSeenAt)}</div>
            </div>
          ) : conn && conn.status === 'pending_qr' ? (
            <QRPanel
              qr={conn.qr}
              status={<span>◌ Waiting for scan…</span>}
              hint={canManage ? <Button size="sm" variant="ghost" onClick={refreshQr} loading={busy}>Refresh QR</Button> : null}
            />
          ) : (
            <div className="flex flex-col items-start gap-3 rounded-[var(--radius)] border border-dashed border-line-strong p-5">
              <p className="text-sm text-text-2">
                {conn?.status === 'banned' ? 'This number was restricted by WhatsApp. Link a new dedicated number.' : conn?.status === 'disconnected' ? 'The linked number is disconnected.' : 'No number linked yet.'}
              </p>
              {canManage ? (
                <Button variant={primaryNext ? 'primary' : 'accent'} onClick={conn?.status === 'disconnected' ? refreshQr : start} loading={busy}>
                  {conn?.status === 'disconnected' ? 'Reconnect (show QR)' : 'Show QR code'}
                </Button>
              ) : (
                <p className="text-[13px] text-text-3">Ask an admin to connect WhatsApp.</p>
              )}
            </div>
          )}
        </div>
        <div className="flex flex-col gap-3 text-[15px] text-text-2">
          <ol className="flex list-decimal flex-col gap-2 pl-5">
            <li>Use a new SIM — not your personal or main business number.</li>
            <li>Open WhatsApp → Linked devices.</li>
            <li>Scan this code.</li>
            <li>Add this number to each client&apos;s bookkeeping group.</li>
          </ol>
          <button type="button" onClick={() => setRisk(true)} className="inline-flex h-10 items-center gap-2 self-start text-sm font-medium text-info underline underline-offset-2">
            <Info size={16} strokeWidth={1.5} /> Why a dedicated number?
          </button>
          <p className="rounded-[var(--radius-sm)] bg-warn-tint px-3 py-2 text-[13px] text-warn">{RISK_NOTE}</p>
          {connected ? (
            <div className="mt-2 flex flex-wrap gap-2">
              {primaryNext ?? (
                <Link href="/clients/groups" className="inline-flex h-11 items-center rounded-[var(--radius-sm)] bg-gold px-4 text-sm font-medium text-on-brand">
                  Map groups to clients
                </Link>
              )}
              {canManage ? <Button variant="secondary" onClick={disconnect}>Disconnect</Button> : null}
            </div>
          ) : null}
        </div>
      </div>
      <Dialog open={risk} onOpenChange={setRisk} title="Why a dedicated number?">
        <p className="text-[15px] text-text-2">{RISK_NOTE}</p>
      </Dialog>
    </Card>
  );
}
