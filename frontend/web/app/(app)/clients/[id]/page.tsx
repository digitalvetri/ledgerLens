import { notFound } from 'next/navigation';
import { requireFirm } from '@ledgerlens/modules/shared/server/context';
import { resolvePeriod } from '@ledgerlens/modules/shared/server/period';
import { loadClientPage } from '@ledgerlens/modules/clients/server/client-page';
import { ClientDetail } from '@ledgerlens/modules/clients/ui/client-detail';

export const metadata = { title: 'Client' };
export const dynamic = 'force-dynamic';

export default async function ClientPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const c = await requireFirm('read', `/clients/${id}`);
  const { period, start, end } = resolvePeriod();
  const d = await loadClientPage(c, id, start, end);
  if (!d) notFound();
  return (
    <ClientDetail
      period={period}
      client={d.client}
      groups={d.groups}
      stats={d.stats}
      statements={d.statements}
      exports={d.exports}
      photos={d.photos}
      canReview={c.can('review')}
      canManage={c.can('manage_clients')}
      canExport={c.can('export')}
    />
  );
}
