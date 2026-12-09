import { Suspense } from 'react';
import { redirect } from 'next/navigation';
import { requireFirm } from '@ledgerlens/modules/shared/server/context';
import { resolveRangeParams } from '@ledgerlens/modules/shared/server/period';
import { loadTallyPage } from '@ledgerlens/modules/reconcile/server/tally-page';
import { TallyView } from '@ledgerlens/modules/reconcile/ui/tally-view';

export const metadata = { title: 'Reconcile' };
export const dynamic = 'force-dynamic';

type SP = { client?: string; period?: string; from?: string; to?: string; preset?: string; banks?: string; upload?: string };

/** §7.3 Tally: one client, any period, all banks or chosen banks. Old links (?period=YYYY-MM, ?upload=1) keep working. */
export default async function TallyPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  if (sp.upload === '1') redirect(sp.client ? `/statements/${sp.client}?upload=1` : '/statements?upload=1');
  const c = await requireFirm('read', '/recon');
  const range = resolveRangeParams(sp);
  const { clients, data } = await loadTallyPage(c, { clientId: sp.client, from: range.from, to: range.to, banks: sp.banks });
  return (
    <Suspense>
      <TallyView clients={clients} range={range} data={data} canReconcile={c.can('reconcile')} canAsk={c.can('ask_in_group')} canShare={c.can('share_reports')} />
    </Suspense>
  );
}
