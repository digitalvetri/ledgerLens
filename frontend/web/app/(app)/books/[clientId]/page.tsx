import { Suspense } from 'react';
import { notFound } from 'next/navigation';
import { requireFirm } from '@ledgerlens/modules/shared/server/context';
import { loadClientBooks } from '@ledgerlens/modules/bookkeeping/server/books';
import { loadTallyPage } from '@ledgerlens/modules/reconcile/server/tally-page';
import { resolveRangeParams } from '@ledgerlens/modules/shared/server/period';
import { ClientBooksView, type BooksTab } from '@ledgerlens/modules/bookkeeping/ui/client-books';
import { ReportTab } from '@ledgerlens/modules/reports/ui/report-tab';
import { TallyView } from '@ledgerlens/modules/reconcile/ui/tally-view';
import { ClientStatementsSection, type StatementsSP } from '@ledgerlens/modules/statements/ui/section';

export const metadata = { title: 'Bookkeeping' };
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TABS: BooksTab[] = ['entries', 'bank', 'cash', 'summary', 'statements', 'compare', 'report'];

type SP = StatementsSP & { tab?: string; banks?: string };

/** Bookkeeping for one company. Statements and Compare-with-bank reuse the Statements and Tally pages' own code. */
export default async function BookkeepingClientPage({ params, searchParams }: { params: Promise<{ clientId: string }>; searchParams: Promise<SP> }) {
  const { clientId } = await params;
  const sp = await searchParams;
  if (!UUID.test(clientId)) notFound();
  const c = await requireFirm('read', `/books/${clientId}`);
  const range = resolveRangeParams(sp);
  const data = await c.db((tx) => loadClientBooks(tx, c.firmId, clientId, range));
  if (!data) notFound();
  const tab = (TABS as string[]).includes(sp.tab ?? '') ? (sp.tab as BooksTab) : 'bank';
  const account = sp.account && data.accounts.some((a) => a.id === sp.account && a.kind === 'bank') ? sp.account : 'all';

  let server: React.ReactNode = null;
  // Statements reads its own filters (account / state / side / q) from the same URL.
  if (tab === 'statements') server = await ClientStatementsSection({ c, clientId, sp, embedded: true });
  else if (tab === 'compare') {
    const t = await loadTallyPage(c, { clientId, from: range.from, to: range.to, banks: sp.banks });
    server = <TallyView clients={t.clients} range={range} data={t.data} canReconcile={c.can('reconcile')} canAsk={c.can('ask_in_group')} canShare={c.can('share_reports')} embedded />;
  } else if (tab === 'report') server = <ReportTab clientId={clientId} clientName={data.client.name} canShare={c.can('share_reports')} />;

  return (
    <Suspense>
      <ClientBooksView key={`${range.from}:${range.to}:${tab}`} data={data} tab={tab} account={account} period={range} canEdit={c.can('review')} canSetOpening={c.can('manage_clients')} server={server} />
    </Suspense>
  );
}
