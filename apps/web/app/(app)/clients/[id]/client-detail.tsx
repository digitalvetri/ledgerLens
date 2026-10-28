'use client';
import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Amount, Badge, Button, Card, EmptyState, Field, Input, PageHeader, Stat, TabPanel, Tabs, Textarea, useToast } from '@ledgerlens/ui';
import { api } from '@/lib/fetch';
import { useExport } from '@/components/common/use-export';
import { istDate, istDateTime } from '@/components/txn/format';
import { periodLabel } from '@/lib/period';

type Props = {
  period: string;
  client: { id: string; name: string; code: string | null; gstin: string | null; notes: string | null };
  groups: { id: string; name: string; captureEnabled: boolean; botIsAdmin: boolean }[];
  stats: { total: number; review: number; inPaise: number; outPaise: number; unmatched: number };
  statements: { id: string; bank: string; rows: number; from: string | null; to: string | null; status: string }[];
  exports: { id: string; status: string; fileName: string | null; createdAt: string }[];
  canManage: boolean;
  canExport: boolean;
};

export function ClientDetail(p: Props) {
  const router = useRouter();
  const toast = useToast();
  const [tab, setTab] = React.useState('overview');
  const { start, busy } = useExport();
  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    try {
      await api(`/api/clients/${p.client.id}`, { method: 'PATCH', json: { name: f.get('name'), code: f.get('code'), gstin: f.get('gstin'), notes: f.get('notes') } });
      toast({ text: 'Saved' });
      router.refresh();
    } catch (err) {
      toast({ text: (err as Error).message });
    }
  }
  async function archive() {
    if (!confirm('Archive this client? Its ledger is kept; groups stop being offered for mapping.')) return;
    await api(`/api/clients/${p.client.id}`, { method: 'PATCH', json: { archived: true } });
    router.push('/clients');
  }
  return (
    <>
      <PageHeader
        title={p.client.name}
        meta={<><Link className="underline underline-offset-2" href="/clients">Clients</Link>{p.client.code ? ` · ${p.client.code}` : ''}{p.client.gstin ? ` · GSTIN ${p.client.gstin}` : ''}</>}
        actions={p.canExport ? <Button variant="accent" loading={busy} onClick={() => start({ scope: 'client', kind: 'xlsx', period: p.period, clientId: p.client.id })}>Export client workbook</Button> : null}
      />
      <Tabs value={tab} onValueChange={setTab} tabs={[{ value: 'overview', label: 'Overview' }, { value: 'groups', label: `Groups (${p.groups.length})` }, { value: 'statements', label: 'Statements' }, { value: 'exports', label: 'Exports' }, ...(p.canManage ? [{ value: 'settings', label: 'Settings' }] : [])]}>
        <TabPanel value="overview" className="pt-5">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label={`${periodLabel(p.period)} transactions`} value={p.stats.total} />
            <Stat label="Needs review" value={p.stats.review} sub={p.stats.review ? <Link className="underline" href={`/review?client=${p.client.id}`}>Review now</Link> : 'None'} />
            <Stat label="In / Out" value={<Amount paise={p.stats.inPaise} />} sub={<>Out <Amount paise={p.stats.outPaise} /></>} />
            <Stat label="Not in bank" value={p.stats.unmatched} sub={<Link className="underline" href={`/recon?client=${p.client.id}`}>Reconciliation</Link>} />
          </div>
          <div className="mt-4">
            <Link className="text-sm underline underline-offset-2" href={`/ledger?client=${p.client.id}&period=${p.period}`}>Open {p.client.name}&apos;s ledger →</Link>
          </div>
        </TabPanel>
        <TabPanel value="groups" className="pt-5">
          <Card>
            {p.groups.length ? (
              <ul className="divide-y divide-line">
                {p.groups.map((g) => (
                  <li key={g.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                    <span className="font-medium">{g.name}</span>
                    <Badge tone={g.captureEnabled ? 'ok' : 'neutral'}>{g.captureEnabled ? 'Capturing' : 'Off'}</Badge>
                    {!g.botIsAdmin ? <span className="text-[12px] text-text-3">Not admin — no group link in exports</span> : null}
                    <span className="ml-auto flex gap-2">
                      <Link className="text-sm underline" href={`/ledger?group=${g.id}&period=${p.period}`}>Ledger</Link>
                      {p.canExport ? <button className="text-sm underline" onClick={() => start({ scope: 'group', kind: 'xlsx', period: p.period, groupId: g.id })}>Download .xlsx</button> : null}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState title="No groups mapped" body="Map a WhatsApp group to this client." action={<Link className="underline" href="/clients/groups">Map groups</Link>} />
            )}
          </Card>
        </TabPanel>
        <TabPanel value="statements" className="pt-5">
          <Card>
            {p.statements.length ? (
              <ul className="divide-y divide-line">
                {p.statements.map((s) => (
                  <li key={s.id} className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
                    <span className="font-medium">{s.bank}</span>
                    <span className="num text-text-2">{istDate(s.from)} – {istDate(s.to)}</span>
                    <span className="num text-text-3">{s.rows} lines</span>
                    <Badge tone={s.status === 'reconciled' ? 'ok' : 'neutral'}>{s.status}</Badge>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState title="No bank statements" body="Upload a CSV or XLSX statement to reconcile screenshots against the bank." action={<Link className="underline" href={`/recon?client=${p.client.id}&upload=1`}>Upload statement</Link>} />
            )}
          </Card>
        </TabPanel>
        <TabPanel value="exports" className="pt-5">
          <Card>
            {p.exports.length ? (
              <ul className="divide-y divide-line">
                {p.exports.map((e) => (
                  <li key={e.id} className="flex items-center gap-3 px-4 py-3 text-sm">
                    <span className="num truncate">{e.fileName ?? '—'}</span>
                    <span className="num text-text-3">{istDateTime(e.createdAt)}</span>
                    {e.status === 'ready' ? <a className="ml-auto underline" href={`/api/exports/${e.id}/download`}>Download</a> : <Badge className="ml-auto">{e.status}</Badge>}
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState title="No client exports yet" body="Use “Export client workbook” for all of this client's groups in one file." />
            )}
          </Card>
        </TabPanel>
        {p.canManage ? (
          <TabPanel value="settings" className="pt-5">
            <Card className="max-w-xl p-5">
              <form onSubmit={save} className="flex flex-col gap-4">
                <Field label="Name" htmlFor="name"><Input id="name" name="name" defaultValue={p.client.name} required /></Field>
                <Field label="Code" htmlFor="code"><Input id="code" name="code" defaultValue={p.client.code ?? ''} /></Field>
                <Field label="GSTIN" htmlFor="gstin"><Input id="gstin" name="gstin" defaultValue={p.client.gstin ?? ''} className="uppercase" /></Field>
                <Field label="Notes" htmlFor="notes"><Textarea id="notes" name="notes" defaultValue={p.client.notes ?? ''} /></Field>
                <div className="flex justify-between">
                  <Button type="button" variant="danger" onClick={archive}>Archive client</Button>
                  <Button type="submit" variant="primary">Save</Button>
                </div>
              </form>
            </Card>
          </TabPanel>
        ) : null}
      </Tabs>
    </>
  );
}
