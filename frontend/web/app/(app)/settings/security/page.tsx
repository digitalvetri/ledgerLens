import { requireFirm } from '@ledgerlens/modules/shared/server/context';
import { Enforce2faForm } from '@ledgerlens/modules/settings/ui/forms';
import { Card } from '@ledgerlens/ui';
import { TwoFactorSetup } from '@ledgerlens/modules/settings/ui/two-factor';
import { ChangePasswordCard } from '@ledgerlens/modules/settings/ui/change-password';

export const metadata = { title: 'Security' };
export const dynamic = 'force-dynamic';

export default async function Page({ searchParams }: { searchParams: Promise<{ required?: string }> }) {
  const sp = await searchParams;
  const c = await requireFirm('read', '/settings/security');
  return (
    <div className="flex max-w-2xl flex-col gap-4">
      {sp.required ? <p role="alert" className="rounded-[var(--radius-sm)] bg-warn-tint px-3 py-2 text-sm text-warn">{c.firm.name} requires two-factor authentication. Set it up to continue.</p> : null}
      <ChangePasswordCard />
      <TwoFactorSetup enabled={!!c.user.twoFactorEnabled} />
      {c.can('manage_settings') ? (
        <Card className="p-5">
          <h2 className="mb-3 text-[18px] font-semibold">Firm policy</h2>
          <Enforce2faForm on={c.firm.settings.enforce_2fa} readOnly={false} />
        </Card>
      ) : null}
    </div>
  );
}
