import { requireFirm } from '@ledgerlens/modules/shared/server/context';
import { loadReportsPage } from '@ledgerlens/modules/reports/server/reports-page';
import { ReportsView, type LinkRow } from '@ledgerlens/modules/reports/ui/reports-view';

export const metadata = { title: 'Reports' };
export const dynamic = 'force-dynamic';

/** §8.5 all client report links: who, what, when, views, status; Share (copy / turn off / new link) and Delete. */
export default async function ReportsPage() {
  const c = await requireFirm('read', '/reports');
  const data = await loadReportsPage(c);
  const links: LinkRow[] = data.links;
  return <ReportsView links={links} clients={data.clients} canShare={c.can('share_reports')} />;
}
