import { requireFirm } from '@ledgerlens/modules/shared/server/context';
import { BookConverterView } from '@ledgerlens/modules/ledger/ui/book-converter-view';

export const metadata = { title: 'Day book / bank book · Book converter' };
export const dynamic = 'force-dynamic';

export default async function DayBookConverterPage() {
  await requireFirm('read', '/book-converter/day-book');
  return <BookConverterView />;
}
