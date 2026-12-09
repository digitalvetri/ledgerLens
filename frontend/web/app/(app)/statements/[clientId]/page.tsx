import { notFound } from 'next/navigation';
import { requireFirm } from '@ledgerlens/modules/shared/server/context';
import { ClientStatementsSection, type StatementsSP } from '@ledgerlens/modules/statements/ui/section';

export const metadata = { title: 'Statements' };
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function ClientStatementsPage({ params, searchParams }: { params: Promise<{ clientId: string }>; searchParams: Promise<StatementsSP> }) {
  const { clientId } = await params;
  const sp = await searchParams;
  if (!UUID.test(clientId)) notFound();
  const c = await requireFirm('read', `/statements/${clientId}`);
  const out = await ClientStatementsSection({ c, clientId, sp });
  if (!out) notFound();
  return out;
}

