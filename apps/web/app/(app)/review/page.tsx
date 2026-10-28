import { Suspense } from 'react';
import { and, asc, clients, eq, isNull, sql, transactions } from '@ledgerlens/db';
import { FLAGS } from '@ledgerlens/core/validate';
import { requireFirm } from '@/lib/context';
import { baseTxnQuery, toDTO } from '@/lib/data/transactions';
import { ReviewQueue } from './queue';

export const metadata = { title: 'Review' };
export const dynamic = 'force-dynamic';

export default async function ReviewPage({ searchParams }: { searchParams: Promise<{ client?: string; flag?: string }> }) {
  const sp = await searchParams;
  const c = await requireFirm('read', '/review');
  const { items, cl } = await c.db(async (tx) => {
    const where = and(
      eq(transactions.firmId, c.firmId),
      eq(transactions.reviewState, 'needs_review'),
      sp.client && /^[0-9a-f-]{36}$/.test(sp.client) ? eq(transactions.clientId, sp.client) : undefined,
      sp.flag ? sql`${sp.flag} = any(${transactions.validationFlags})` : undefined,
    );
    const rows = await baseTxnQuery(tx).where(where).orderBy(asc(transactions.createdAt)).limit(500);
    const cl = await tx.select({ id: clients.id, name: clients.name }).from(clients).where(and(eq(clients.firmId, c.firmId), isNull(clients.archivedAt))).orderBy(asc(clients.name));
    return { items: rows.map(toDTO), cl };
  });
  return (
    <Suspense>
      <ReviewQueue items={items} clients={cl} flags={Object.values(FLAGS)} presets={c.firm.settings.ask_presets} canReview={c.can('review')} />
    </Suspense>
  );
}
