import Link from 'next/link';
import { Badge, Card, EmptyState, PageHeader, Stat } from '@ledgerlens/ui';
import { ClientsGrid } from '@ledgerlens/modules/clients/ui/clients-grid';
import { ClientsTable } from '@ledgerlens/modules/clients/ui/clients-table';
import { requireFirm } from '@ledgerlens/modules/shared/server/context';
import {
  duplicateSets,
  loadClients,
  loadRemovedClients,
  possibleDuplicateSets,
  type ClientRow,
} from '@ledgerlens/modules/clients/server/clients';
import { periodLabel, resolvePeriod } from '@ledgerlens/modules/shared/server/period';
import { ago, istDate } from '@ledgerlens/modules/shared/ui/format';
import { NewClientButton } from '@ledgerlens/modules/clients/ui/new-client';
import { RemoveClientButton } from '@ledgerlens/modules/clients/ui/remove-client';
import {
  CheckDuplicatesButton,
  ClientsViewTabs,
  RemoveDuplicateClientsButton,
  RestoreClientButton,
} from '@ledgerlens/modules/clients/ui/duplicates';

export const metadata = { title: 'Clients' };
export const dynamic = 'force-dynamic';

const th = 'micro px-4 py-2.5 font-medium';

export default async function ClientsPage({ searchParams }: { searchParams: Promise<{ view?: string; layout?: string }> }) {
  const sp = await searchParams;
  const view = sp.view === 'duplicates' || sp.view === 'removed' ? sp.view : 'all';
  const c = await requireFirm('read', '/clients');
  const { period, start, end } = resolvePeriod();
  const { rows, removed } = await c.db(async (tx) => ({
    rows: await loadClients(tx, c.firmId, start, end),
    removed: await loadRemovedClients(tx, c.firmId),
  }));
  const sets = duplicateSets(rows);
  const copies = sets.reduce((n, s) => n + s.length - 1, 0);
  const possible = possibleDuplicateSets(rows);
  const mon = periodLabel(period).slice(0, 3).toUpperCase();
  const canManage = c.can('manage_clients');
  return (
    <>
      <PageHeader
        title={
          <>
            Clients <span className="num text-[15px] font-normal text-text-3">({rows.length})</span>
          </>
        }
        meta="Every business you keep books for — their WhatsApp groups, this month’s screenshots and what’s waiting for review."
        actions={
          <>
            {view === 'duplicates' ? <CheckDuplicatesButton /> : null}
            {view === 'duplicates' && canManage && copies > 0 ? (
              <RemoveDuplicateClientsButton copies={copies} names={sets.length} />
            ) : null}
            <Link
              href="/clients/groups"
              className="inline-flex h-11 items-center rounded-[var(--radius-sm)] border border-line-strong bg-surface px-4 text-sm font-medium hover:bg-surface-2"
            >
              Map groups
            </Link>
            {canManage ? <NewClientButton /> : null}
          </>
        }
      />
      {rows.length ? <Summary rows={rows} mon={mon} /> : null}
      <ClientsViewTabs
        view={view}
        counts={{ all: rows.length, duplicates: copies + possible.length, removed: removed.length }}
      />

      {view === 'duplicates' ? (
        !sets.length && !possible.length ? (
          <Card>
            <EmptyState
              title="No duplicate clients"
              body="No two clients share a name or GSTIN, and no names look alike. Press “Check for duplicates” any time to check again."
            />
          </Card>
        ) : (
          <div className="flex flex-col gap-4">
            {sets.length ? (
              <p className="text-sm text-text-2">
                {sets.length} name{sets.length > 1 ? 's appear' : ' appears'} more than once.{' '}
                <strong>Keep</strong> marks the copy that stays (most WhatsApp groups, then most entries, then
                oldest); <strong>Remove</strong> copies are archived and their groups are no longer read.
              </p>
            ) : null}
            {sets.map((set) => (
              <Card key={set[0]!.id} className="overflow-x-auto">
                <div className="border-b border-line bg-surface-2 px-4 py-2.5 font-medium">
                  {set[0]!.name}{' '}
                  <span className="num text-[13px] font-normal text-text-3">× {set.length}</span>
                </div>
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-line text-left">
                      <th className={th}>Copy</th>
                      <th className={`${th} text-right`}>Groups</th>
                      <th className={`${th} text-right`}>Entries</th>
                      <th className={th}>Created</th>
                      <th className={th}>Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {set.map((r, i) => (
                      <tr key={r.id}>
                        <td className="px-4 py-3">
                          <Link className="hover:underline" href={`/clients/${r.id}`}>
                            {r.name}
                          </Link>
                        </td>
                        <td className="num px-4 py-3 text-right">{r.groups}</td>
                        <td className="num px-4 py-3 text-right">{r.txns}</td>
                        <td className="px-4 py-3 text-text-2">{ago(new Date(r.created_at).toISOString())}</td>
                        <td className="px-4 py-3">
                          {i === 0 ? <Badge tone="ok">Keep</Badge> : <Badge tone="bad">Remove</Badge>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Card>
            ))}
            {possible.length ? (
              <>
                <h2 className="mt-2 text-base font-semibold">
                  Possible duplicates{' '}
                  <span className="num text-[13px] font-normal text-text-3">({possible.length})</span>
                </h2>
                <p className="-mt-2 text-sm text-text-2">
                  These may be the same business: the same GSTIN, or names that match once “Pvt Ltd”, “&amp;
                  Co”, dots and plurals are ignored. They are <strong>not</strong> removed automatically —
                  open them to check, and remove the extra one if they are the same.
                </p>
                {possible.map((p) => (
                  <Card key={p.rows.map((r) => r.id).join()} className="overflow-x-auto">
                    <div className="flex items-center gap-2 border-b border-line bg-surface-2 px-4 py-2.5 font-medium">
                      <Badge tone="warn">{p.reason === 'gstin' ? 'Same GSTIN' : 'Similar names'}</Badge>
                      <span className="truncate">{p.rows.map((r) => r.name).join(' · ')}</span>
                    </div>
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b border-line text-left">
                          <th className={th}>Client</th>
                          <th className={th}>GSTIN</th>
                          <th className={`${th} text-right`}>Groups</th>
                          <th className={`${th} text-right`}>Entries</th>
                          <th className={th}>Created</th>
                          {canManage ? (
                            <th className="w-12 px-2 py-2.5">
                              <span className="sr-only">Actions</span>
                            </th>
                          ) : null}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-line">
                        {p.rows.map((r) => (
                          <tr key={r.id}>
                            <td className="px-4 py-3">
                              <Link className="font-medium hover:underline" href={`/clients/${r.id}`}>
                                {r.name}
                              </Link>
                            </td>
                            <td className="num px-4 py-3 text-text-2">{r.gstin ?? '—'}</td>
                            <td className="num px-4 py-3 text-right">{r.groups}</td>
                            <td className="num px-4 py-3 text-right">{r.txns}</td>
                            <td className="px-4 py-3 text-text-2">
                              {ago(new Date(r.created_at).toISOString())}
                            </td>
                            {canManage ? (
                              <td className="px-2 py-1.5 text-right">
                                <RemoveClientButton id={r.id} name={r.name} groups={r.groups} />
                              </td>
                            ) : null}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </Card>
                ))}
              </>
            ) : null}
          </div>
        )
      ) : view === 'removed' ? (
        !removed.length ? (
          <Card>
            <EmptyState
              title="No removed clients"
              body="Clients you remove, or duplicates you clean up, are listed here."
            />
          </Card>
        ) : (
          <Card className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line bg-surface-2 text-left">
                  <th className={th}>Client</th>
                  <th className={th}>Reason</th>
                  <th className={`${th} text-right`}>Entries kept</th>
                  <th className={th}>Removed</th>
                  {canManage ? (
                    <th className="w-28 px-2 py-2.5">
                      <span className="sr-only">Actions</span>
                    </th>
                  ) : null}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {removed.map((r) => (
                  <tr key={r.id}>
                    <td className="px-4 py-3">
                      <Link className="font-medium hover:underline" href={`/clients/${r.id}`}>
                        {r.name}
                      </Link>
                    </td>
                    <td className="px-4 py-3">
                      {r.kept_name ? (
                        <Badge tone="warn">Duplicate of {r.kept_name}</Badge>
                      ) : (
                        <Badge>Removed</Badge>
                      )}
                    </td>
                    <td className="num px-4 py-3 text-right">{r.txns}</td>
                    <td
                      className="px-4 py-3 text-text-2"
                      title={istDate(new Date(r.archived_at).toISOString())}
                    >
                      {ago(new Date(r.archived_at).toISOString())}
                    </td>
                    {canManage ? (
                      <td className="px-2 py-1.5 text-right">
                        <RestoreClientButton id={r.id} name={r.name} />
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        )
      ) : !rows.length ? (
        <Card>
          <EmptyState
            title="No clients yet"
            body="Clients are created automatically when you map WhatsApp groups — or add one by hand."
            action={
              <Link className="underline" href="/clients/groups">
                Map groups to clients
              </Link>
            }
          />
        </Card>
      ) : (
        <AllClients rows={rows} mon={mon} canManage={canManage} layout={sp.layout === 'compact' || sp.layout === 'list' ? sp.layout : 'table'} />
      )}
    </>
  );
}

function AllClients({ rows, mon, canManage, layout }: { rows: ClientRow[]; mon: string; canManage: boolean; layout: 'table' | 'list' | 'compact' }) {
  const m = mon.charAt(0) + mon.slice(1).toLowerCase();
  const cards = rows.map((r) => ({
    id: r.id,
    name: r.name,
    code: r.code,
    groups: r.groups,
    captures: r.captures,
    review: r.review,
    txns: r.txns,
    last_capture: r.last_capture ? new Date(r.last_capture).toISOString() : null,
  }));
  if (layout === 'table') return <ClientsTable rows={cards} mon={m} canManage={canManage} />;
  return <ClientsGrid rows={cards} mon={m} canManage={canManage} layout={layout} />;
}

/** Four figures across all clients, above the tabs — same plain tiles as Bookkeeping. */
function Summary({ rows, mon }: { rows: ClientRow[]; mon: string }) {
  const sum = (k: 'captures' | 'review' | 'groups') => rows.reduce((n, r) => n + r[k], 0);
  const activeToday = rows.filter((r) => r.last_capture && Date.now() - new Date(r.last_capture).getTime() < 864e5).length;
  const nf = (n: number) => n.toLocaleString('en-IN');
  const m = mon.charAt(0) + mon.slice(1).toLowerCase();
  return (
    <div className="grid grid-cols-2 gap-3 pb-4 lg:grid-cols-4">
      <Stat label="Clients" value={nf(rows.length)} sub={`${activeToday} active today`} />
      <Stat label={`${m} captures`} value={nf(sum('captures'))} sub="Screenshots this month" />
      <Stat label="Waiting review" value={nf(sum('review'))} sub={`${rows.filter((r) => r.review).length} clients`} />
      <Stat label="WhatsApp groups" value={nf(sum('groups'))} sub="Mapped to clients" />
    </div>
  );
}
