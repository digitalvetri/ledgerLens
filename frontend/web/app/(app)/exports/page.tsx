import { Suspense } from 'react';
import { requireFirm } from '@ledgerlens/modules/shared/server/context';
import { resolvePeriod } from '@ledgerlens/modules/shared/server/period';
import { loadExportsPage } from '@ledgerlens/modules/exports/server/exports-page';
import { ExportsView } from '@ledgerlens/modules/exports/ui/exports-view';

export const metadata = { title: 'Exports' };
export const dynamic = 'force-dynamic';

export default async function ExportsPage({ searchParams }: { searchParams: Promise<{ period?: string }> }) {
  const sp = await searchParams;
  const c = await requireFirm('read', '/exports');
  const { period, current } = resolvePeriod(sp.period);
  const d = await loadExportsPage(c, period);
  return (
    <Suspense>
      <ExportsView
        period={period}
        current={current}
        canExport={c.can('export')}
        groups={d.groups}
        history={d.history}
        schedules={d.schedules}
      />
    </Suspense>
  );
}
