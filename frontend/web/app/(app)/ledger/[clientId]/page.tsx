import { Suspense } from 'react';
import { notFound, redirect } from 'next/navigation';
import { and, asc, clients, deCapturePostings, deCompanies, deVouchers, eq, isNull } from '@ledgerlens/db';
import { requireFirm } from '@ledgerlens/modules/shared/server/context';
import { loadClientBooks } from '@ledgerlens/modules/bookkeeping/server/books';
import { resolveRangeParams } from '@ledgerlens/modules/shared/server/period';
import { LedgerDays } from '@ledgerlens/modules/ledger/ui/ledger-days';

export const metadata = { title: 'Ledger' };
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type SP = { from?: string; to?: string; period?: string; preset?: string; tab?: string; account?: string; group?: string };

/** Day-to-day ledger for one company (read-only). Old /ledger/[id]?tab=bank|cash|summary links go to Bookkeeping. */
export default async function LedgerClientPage({ params, searchParams }: { params: Promise<{ clientId: string }>; searchParams: Promise<SP> }) {
  const { clientId } = await params;
  const sp = await searchParams;
  if (!UUID.test(clientId)) notFound();
  if (sp.tab && ['bank', 'cash', 'summary'].includes(sp.tab)) {
    const q = new URLSearchParams(Object.entries({ from: sp.from, to: sp.to, period: sp.period, preset: sp.preset, tab: sp.tab, account: sp.account }).filter(([, v]) => v) as [string, string][]);
    redirect(`/books/${clientId}?${q}`);
  }
  const c = await requireFirm('read', `/ledger/${clientId}`);
  // No period asked for: the whole financial year, so screenshots dated in earlier months show too.
  const range = resolveRangeParams(sp.from || sp.to || sp.period || sp.preset ? sp : { preset: 'this_fy' });
  const data = await c.db((tx) => loadClientBooks(tx, c.firmId, clientId, range, { ledger: true }));
  if (!data) notFound();
  // The client's AuditOS Books company, where "Copy to Books" takes the ledgers and vouchers (none yet = create one there).
  const [books] = await c.db((tx) =>
    tx.select({ id: deCompanies.id }).from(deCompanies)
      .where(and(eq(deCompanies.firmId, c.firmId), eq(deCompanies.clientId, clientId), eq(deCompanies.space, 'auditos'), eq(deCompanies.active, true), isNull(deCompanies.deletedAt)))
      .orderBy(asc(deCompanies.createdAt)).limit(1),
  );
  // Ledger → Books on its own: the switch, and where each entry stands in Books.
  const [auto] = await c.db((tx) => tx.select({ on: clients.booksAutoPost }).from(clients).where(and(eq(clients.firmId, c.firmId), eq(clients.id, clientId))));
  const posted = books
    ? await c.db((tx) =>
        tx.select({ txId: deCapturePostings.transactionId, status: deCapturePostings.status, error: deCapturePostings.error, voucher: deVouchers.status, gone: deVouchers.deletedAt })
          .from(deCapturePostings).leftJoin(deVouchers, eq(deVouchers.id, deCapturePostings.voucherId)).where(eq(deCapturePostings.tallyCompanyId, books.id)),
      )
    : [];
  const booksStatus = Object.fromEntries(posted.map((p) => [p.txId, { status: p.status as 'posted' | 'skipped' | 'failed', error: p.error, dealt: p.status === 'skipped' || (!!p.voucher && p.voucher !== 'cancelled' && !p.gone) }]));
  return (
    <Suspense>
      <LedgerDays key={`${range.from}:${range.to}`} data={data} period={range} booksCompanyId={books?.id ?? null} booksAuto={auto?.on ?? true} booksStatus={booksStatus} initialGroup={sp.group && data.groups.some((g) => g.id === sp.group) ? sp.group : ''} />
    </Suspense>
  );
}
