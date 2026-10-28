import { requireFirm } from '@/lib/context';
import { FirmProfileForm } from '@/components/settings/forms';

export const metadata = { title: 'Settings' };

export default async function Page() {
  const c = await requireFirm('read', '/settings');
  return <FirmProfileForm name={c.firm.name} gstin={c.firm.gstin} readOnly={!c.can('manage_settings')} />;
}
