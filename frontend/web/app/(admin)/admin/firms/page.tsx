import { requireSuperAdmin } from '@ledgerlens/modules/admin/server/admin';
import { loadAdminFirms, loadUserAiKeyHint } from '@ledgerlens/modules/admin/server/admin-pages';
import { FirmsView, type FirmRow } from '@ledgerlens/modules/admin/ui/firms-view';

export const metadata = { title: 'Admin · Firms' };
export const dynamic = 'force-dynamic';

export default async function AdminFirms() {
  await requireSuperAdmin();
  const [rows, userKeyHint]: [FirmRow[], string | null] = await Promise.all([loadAdminFirms(), loadUserAiKeyHint()]);
  return <FirmsView rows={rows} userKeyHint={userKeyHint} />;
}
