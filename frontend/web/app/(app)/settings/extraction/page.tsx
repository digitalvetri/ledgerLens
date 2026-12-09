import { requireFirm } from '@ledgerlens/modules/shared/server/context';
import { ExtractionForm } from '@ledgerlens/modules/settings/ui/forms';

export const metadata = { title: 'Extraction settings' };

export default async function Page() {
  const c = await requireFirm('read', '/settings/extraction');
  return <ExtractionForm s={c.firm.settings} readOnly={!c.can('manage_settings')} />;
}
