import { requireSuperAdmin } from '@ledgerlens/modules/admin/server/admin';
import { loadAiCost, loadUserLogins } from '@ledgerlens/modules/admin/server/user-logins';
import { AiCostTable } from '@ledgerlens/modules/admin/ui/ai-cost-table';
import { UserLoginsView } from '@ledgerlens/modules/admin/ui/user-logins-view';

export const metadata = { title: 'Admin · User accounts' };
export const dynamic = 'force-dynamic';

export default async function UserAccountsPage() {
  await requireSuperAdmin();
  const [rows, cost] = await Promise.all([loadUserLogins(), loadAiCost()]);
  return (
    <>
      <UserLoginsView rows={rows} />
      <AiCostTable {...cost} />
    </>
  );
}
