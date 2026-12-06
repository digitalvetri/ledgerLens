'use client';
import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Eye, Link2Off, Lock, Share2, Trash2 } from 'lucide-react';
import { Badge, Button, Card, Dialog, EmptyState, Field, PageHeader, Select, useToast } from '@ledgerlens/ui';
import { api } from '../../shared/ui/fetch';
import { ShareWithClientDialog } from './share-with-client';
import { istDate, istDateTime } from '../../shared/ui/format';

export interface LinkRow { id: string; clientId: string; client: string; mode: 'live' | 'snapshot'; version: number | null; period: string; banks: string; createdBy: string; createdAt: string; views: number; lastViewedAt: string | null; state: 'active' | 'revoked' | 'expired'; pin: boolean; expiresAt: string | null; hasPdf: boolean; shareable: boolean }

const STATE = { active: { label: 'On', tone: 'ok' }, revoked: { label: 'Off', tone: 'neutral' }, expired: { label: 'Expired', tone: 'warn' } } as const;

export function ReportsView({ links, clients, canShare }: { links: LinkRow[]; clients: { id: string; name: string }[]; canShare: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [pick, setPick] = React.useState(false);
  const [share, setShare] = React.useState<{ id: string; name: string } | null>(null);
  const [del, setDel] = React.useState<LinkRow | null>(null);
  const [deleting, setDeleting] = React.useState(false);

  async function remove(l: LinkRow) {
    setDeleting(true);
    try {
      await api(`/api/reports/${l.id}`, { method: 'DELETE' });
      toast({ text: 'Report link deleted' });
      setDel(null);
      router.refresh();
    } catch (e) {
      toast({ text: (e as Error).message });
    } finally {
      setDeleting(false);
    }
  }

  async function revoke(l: LinkRow) {
    try {
      await api(`/api/reports/${l.id}/revoke`, { method: 'POST' });
      toast({ text: 'Link turned off — it no longer opens' });
      router.refresh();
    } catch (e) {
      toast({ text: (e as Error).message });
    }
  }

  const actions = (l: LinkRow) => (
    <div className="flex flex-wrap justify-end gap-1">
      {canShare && l.shareable ? <Button size="sm" variant="ghost" className="min-h-10" onClick={() => setShare({ id: l.clientId, name: l.client })}><Share2 size={14} /> Share</Button> : null}
      {canShare && !l.shareable && l.state === 'active' ? <Button size="sm" variant="ghost" className="min-h-10 text-bad" onClick={() => revoke(l)}><Link2Off size={14} /> Turn off link</Button> : null}
      {canShare ? <Button size="sm" variant="ghost" className="min-h-10 text-bad" onClick={() => setDel(l)} aria-label={`Delete report link for ${l.client}`}><Trash2 size={14} /> Delete</Button> : null}
    </div>
  );

  return (
    <>
      <PageHeader
        title="Reports"
        meta="Each client's live link opens their Client dashboard from Data entry, always up to date. Use Share to copy the link, turn it off, or make a new one."
        actions={canShare ? <Button variant="accent" className="min-h-11" onClick={() => setPick(true)}><Share2 size={15} /> Share with client</Button> : null}
      />
      {!links.length ? (
        <Card><EmptyState title="No reports shared yet" body="Open Reconcile for a client and press “Share with client”, or start here." action={canShare ? <Button variant="secondary" onClick={() => setPick(true)}>Share with client</Button> : undefined} /></Card>
      ) : (
        <Card>
          <table className="hidden w-full text-sm lg:table">
            <thead className="text-left text-[12px] text-text-3">
              <tr>
                <th className="px-4 py-2 font-normal">Client</th>
                <th className="px-2 py-2 font-normal">Type</th>
                <th className="px-2 py-2 font-normal">Period</th>
                <th className="px-2 py-2 font-normal">Banks</th>
                <th className="px-2 py-2 font-normal">Created</th>
                <th className="px-2 py-2 text-right font-normal">Views</th>
                <th className="px-2 py-2 font-normal">Status</th>
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {links.map((l) => (
                <tr key={l.id}>
                  <td className="px-4 py-2.5 font-medium">{l.client}</td>
                  <td className="px-2 py-2.5">{l.mode === 'live' ? 'Live' : `Snapshot v${l.version}`}{l.pin ? <Lock size={12} className="ml-1 inline text-text-3" aria-label="PIN" /> : null}</td>
                  <td className="num px-2 py-2.5 capitalize">{l.period}</td>
                  <td className="px-2 py-2.5 text-text-2">{l.banks}</td>
                  <td className="px-2 py-2.5 text-text-2"><span className="num">{istDate(l.createdAt)}</span> · {l.createdBy}</td>
                  <td className="num px-2 py-2.5 text-right" title={l.lastViewedAt ? `Last viewed ${istDateTime(l.lastViewedAt)}` : 'Not opened yet'}>{l.views}</td>
                  <td className="px-2 py-2.5"><Badge tone={STATE[l.state].tone}>{STATE[l.state].label}</Badge></td>
                  <td className="px-4 py-1 text-right">{actions(l)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <ul className="divide-y divide-line lg:hidden">
            {links.map((l) => (
              <li key={l.id} className="flex flex-col gap-1.5 px-4 py-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium">{l.client}</span>
                  <Badge tone={STATE[l.state].tone}>{STATE[l.state].label}</Badge>
                </div>
                <div className="text-[13px] text-text-2">{l.mode === 'live' ? 'Live' : `Snapshot v${l.version}`} · <span className="capitalize">{l.period}</span> · {l.banks}</div>
                <div className="flex items-center gap-1 text-[12px] text-text-3"><Eye size={12} /> {l.views} views{l.lastViewedAt ? ` · last ${istDateTime(l.lastViewedAt)}` : ''}</div>
                {actions(l)}
              </li>
            ))}
          </ul>
        </Card>
      )}

      {pick ? <PickClient clients={clients} onClose={() => setPick(false)} onNext={(c) => { setPick(false); setShare(c); }} /> : null}
      {share ? <ShareWithClientDialog clientId={share.id} clientName={share.name} onClose={() => { setShare(null); router.refresh(); }} /> : null}
      {del ? (
        <Dialog open onOpenChange={(o) => !o && !deleting && setDel(null)} title="Delete this report link?">
          <p className="mb-1 text-sm text-text-2">
            {del.client} · {del.mode === 'live' ? 'Live' : `Snapshot v${del.version}`} · <span className="capitalize">{del.period}</span> · {del.banks}
          </p>
          <p className="mb-4 text-sm text-text-2">
            {del.state === 'active' ? 'Anyone who has this link will no longer be able to open it. ' : ''}It will be removed from this list. This can’t be undone.
            {del.views > 0 ? ` It has been opened ${del.views} time${del.views === 1 ? '' : 's'}.` : ''}
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" disabled={deleting} onClick={() => setDel(null)}>Cancel</Button>
            <Button variant="danger" className="min-h-11" loading={deleting} onClick={() => remove(del)}><Trash2 size={15} /> Delete</Button>
          </div>
        </Dialog>
      ) : null}
    </>
  );
}

function PickClient({ clients, onClose, onNext }: { clients: { id: string; name: string }[]; onClose: () => void; onNext: (c: { id: string; name: string }) => void }) {
  const [clientId, setClientId] = React.useState(clients[0]?.id ?? '');
  const c = clients.find((x) => x.id === clientId);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Share with client">
      <div className="flex flex-col gap-3">
        <Field label="Client" htmlFor="rc"><Select id="rc" className="h-11" value={clientId} onChange={(e) => setClientId(e.target.value)}>{clients.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select></Field>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="accent" className="min-h-11" disabled={!c} onClick={() => c && onNext(c)}>Next</Button>
        </div>
      </div>
    </Dialog>
  );
}
