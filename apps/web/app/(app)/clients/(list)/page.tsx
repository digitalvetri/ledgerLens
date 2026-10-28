import Link from 'next/link';
import { Card, EmptyState, PageHeader } from '@ledgerlens/ui';
import { ClientsMobileList } from './mobile-list';
import { requireFirm } from '@/lib/context';
import { loadClients } from '@/lib/data/clients';
import { periodLabel, resolvePeriod } from '@/lib/period';
import { ago } from '@/components/txn/format';
import { NewClientButton } from './new-client';

export const metadata = { title: 'Clients' };
export const dynamic = 'force-dynamic';

export default async function ClientsPage() {
  const c = await requireFirm('read', '/clients');
  const { period, start, end } = resolvePeriod();
  const rows = await c.db((tx) => loadClients(tx, c.firmId, start, end));
  const mon = periodLabel(period).slice(0, 3).toUpperCase();
  return (
    <>
      <PageHeader
        title={<>Clients <span className="num text-[15px] font-normal text-text-3">({rows.length})</span></>}
        actions={
          <>
            <Link href="/clients/groups" className="inline-flex h-11 items-center rounded-[var(--radius-sm)] border border-line-strong bg-surface px-4 text-sm font-medium hover:bg-surface-2">Map groups</Link>
            {c.can('manage_clients') ? <NewClientButton /> : null}
          </>
        }
      />
      {!rows.length ? (
        <Card>
          <EmptyState title="No clients yet" body="Clients are created automatically when you map WhatsApp groups — or add one by hand." action={<Link className="underline" href="/clients/groups">Map groups to clients</Link>} />
        </Card>
      ) : (
        <>
          <Card className="hidden overflow-x-auto sm:block">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line bg-surface-2 text-left">
                  <th className="micro px-4 py-2.5 font-medium">Client</th>
                  <th className="micro px-4 py-2.5 text-right font-medium">Groups</th>
                  <th className="micro px-4 py-2.5 text-right font-medium">{mon} captures</th>
                  <th className="micro px-4 py-2.5 text-right font-medium">Review</th>
                  <th className="micro px-4 py-2.5 font-medium">Last capture</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((r) => (
                  <tr key={r.id} className="hover:bg-surface-2">
                    <td className="px-4 py-3"><Link className="font-medium hover:underline" href={`/clients/${r.id}`}>{r.name}</Link>{r.code ? <span className="num ml-2 text-[12px] text-text-3">{r.code}</span> : null}</td>
                    <td className="num px-4 py-3 text-right">{r.groups}</td>
                    <td className="num px-4 py-3 text-right">{r.captures.toLocaleString('en-IN')}</td>
                    <td className={`num px-4 py-3 text-right ${r.review ? 'text-warn' : ''}`}>{r.review}</td>
                    <td className="px-4 py-3 text-text-2">{r.last_capture ? ago(new Date(r.last_capture).toISOString()) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
          <div className="sm:hidden">
            <ClientsMobileList rows={rows} />
          </div>
        </>
      )}
    </>
  );
}
