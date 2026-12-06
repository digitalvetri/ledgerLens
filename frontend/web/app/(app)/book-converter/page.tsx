import { requireFirm } from '@ledgerlens/modules/shared/server/context';
import { BookConverterHub } from '@ledgerlens/modules/ledger/ui/book-converter-hub';

export const metadata = { title: 'Book converter' };
export const dynamic = 'force-dynamic';

export default async function BookConverterPage() {
  await requireFirm('read', '/book-converter');
  return <BookConverterHub />;
}
