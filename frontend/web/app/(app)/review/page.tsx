import { Suspense } from 'react';
import { FLAGS } from '@ledgerlens/core/validate';
import { requireFirm } from '@ledgerlens/modules/shared/server/context';
import { loadReviewQueue } from '@ledgerlens/modules/review/server/review-page';
import { ReviewQueue } from '@ledgerlens/modules/review/ui/queue';

export const metadata = { title: 'Review' };
export const dynamic = 'force-dynamic';

export default async function ReviewPage({ searchParams }: { searchParams: Promise<{ show?: string; client?: string; flag?: string; sort?: string }> }) {
  const sp = await searchParams;
  const c = await requireFirm('read', '/review');
  const { items, cl, counts } = await loadReviewQueue(c, sp);
  return (
    <Suspense>
      <ReviewQueue key={sp.show === 'held' ? 'held' : 'review'} held={sp.show === 'held'} counts={counts} items={items} clients={cl} flags={Object.values(FLAGS)} presets={c.firm.settings.ask_presets} canReview={c.can('review')} />
    </Suspense>
  );
}
