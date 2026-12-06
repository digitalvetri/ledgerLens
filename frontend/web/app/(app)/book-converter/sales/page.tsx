import { requireFirm } from '@ledgerlens/modules/shared/server/context';
import { InvoiceConverterView } from '@ledgerlens/modules/ledger/ui/invoice-converter-view';

export const metadata = { title: 'Sales invoices · Book converter' };
export const dynamic = 'force-dynamic';

export default async function SalesConverterPage() {
  await requireFirm('read', '/book-converter/sales');
  return <InvoiceConverterView side="sales" />;
}
