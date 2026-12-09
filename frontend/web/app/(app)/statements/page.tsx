import { Suspense } from 'react';
import { fyStartYear, istToday } from '@ledgerlens/core/periods';
import { requireFirm } from '@ledgerlens/modules/shared/server/context';
import { loadStatementsHome } from '@ledgerlens/modules/statements/server/statements-page';
import { StatementsHome, type ClientRow } from '@ledgerlens/modules/statements/ui/statements-home';

export const metadata = { title: 'Statements' };
export const dynamic = 'force-dynamic';

export default async function StatementsPage({ searchParams }: { searchParams: Promise<{ fy?: string }> }) {
  const sp = await searchParams;
  const c = await requireFirm('read', '/statements');
  const thisFy = fyStartYear(istToday());
  const fy = sp.fy && /^\d{4}$/.test(sp.fy) && Math.abs(Number(sp.fy) - thisFy) <= 10 ? Number(sp.fy) : thisFy;
  const rows: ClientRow[] = await loadStatementsHome(c, fy);

  return (
    <Suspense>
      <StatementsHome rows={rows} fy={fy} thisFy={thisFy} canUpload={c.can('reconcile')} />
    </Suspense>
  );
}
