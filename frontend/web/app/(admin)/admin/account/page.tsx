import { requireSuperAdmin } from '@ledgerlens/modules/admin/server/admin';
import { ChangePasswordCard } from '@ledgerlens/modules/settings/ui/change-password';
import { TwoFactorSetup } from '@ledgerlens/modules/settings/ui/two-factor';
import { AccountProfile } from '@ledgerlens/modules/admin/ui/profile';

export const metadata = { title: 'My account' };
export const dynamic = 'force-dynamic';

export default async function AdminAccount() {
  const s = await requireSuperAdmin();
  return (
    <>
      <div className="pb-6">
        <h1 className="text-[26px] font-semibold tracking-tight">My account</h1>
        <p className="mt-1 text-[14px] text-text-3">Your super admin profile, password and sign-in security.</p>
      </div>
      <div className="grid gap-6 xl:grid-cols-[1fr_1fr]">
        <div className="flex flex-col gap-6">
          <AccountProfile name={s.user.name} email={s.user.email} />
          <TwoFactorSetup enabled={!!s.user.twoFactorEnabled} />
        </div>
        <ChangePasswordCard />
      </div>
    </>
  );
}
