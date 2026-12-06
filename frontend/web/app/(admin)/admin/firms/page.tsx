import { loadAdminFirms } from '@ledgerlens/modules/admin/server/admin-pages';
import { FirmsView, type FirmRow } from '@ledgerlens/modules/admin/ui/firms-view';

export const metadata = { title: 'Admin · Firms' };
export const dynamic = 'force-dynamic';

export default async function AdminFirms() {
  const rows: FirmRow[] = await loadAdminFirms();
  return <FirmsView rows={rows} />;
}
