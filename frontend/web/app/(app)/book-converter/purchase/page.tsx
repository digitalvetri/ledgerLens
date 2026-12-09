import { requireFirm } from '@ledgerlens/modules/shared/server/context';
import { InvoiceConverterView } from '@ledgerlens/modules/ledger/ui/invoice-converter-view';

export const metadata = { title: 'Purchase bills · Book converter' };
export const dynamic = 'force-dynamic';

export default async function PurchaseConverterPage() {
  await requireFirm('read', '/book-converter/purchase');
  return <InvoiceConverterView side="purchase" />;
}
