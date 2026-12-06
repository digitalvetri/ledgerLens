import { requireFirm } from '@ledgerlens/modules/shared/server/context';
import { RetentionForm } from '@ledgerlens/modules/settings/ui/forms';

export const metadata = { title: 'Data retention' };

export default async function Page() {
  const c = await requireFirm('read', '/settings/retention');
  return <RetentionForm months={c.firm.settings.retention_months} readOnly={!c.can('manage_settings')} />;
}
