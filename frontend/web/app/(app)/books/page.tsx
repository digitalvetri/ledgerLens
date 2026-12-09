import { Suspense } from 'react';
import { requireFirm } from '@ledgerlens/modules/shared/server/context';
import { resolveRangeParams } from '@ledgerlens/modules/shared/server/period';
import { loadCompanyList } from '@ledgerlens/modules/bookkeeping/server/company-list';
import { BooksHome } from '@ledgerlens/modules/bookkeeping/ui/books-home';

export const metadata = { title: 'Bookkeeping' };
export const dynamic = 'force-dynamic';

/** Bookkeeping: one row per company → /books/[clientId]. */
export default async function BookkeepingPage({ searchParams }: { searchParams: Promise<{ from?: string; to?: string; period?: string; preset?: string }> }) {
  const sp = await searchParams;
  const c = await requireFirm('read', '/books');
  const range = resolveRangeParams(sp);
  const { rows, hint } = await loadCompanyList(c, range);
  return (
    <Suspense>
      <BooksHome rows={rows} period={range} base="/books" hint={hint} />
    </Suspense>
  );
}
