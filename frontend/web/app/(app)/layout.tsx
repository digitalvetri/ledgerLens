import { AppShell } from '@ledgerlens/modules/shared/ui/shell/app-shell';
import { requireFirm } from '@ledgerlens/modules/shared/server/context';
import { loadAppShell } from '@ledgerlens/modules/shared/server/app-shell';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';

export const dynamic = 'force-dynamic';

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const path = (await headers()).get('x-pathname') ?? '/dashboard';
  const c = await requireFirm('read', path);
  // A User login (a business keeping its own books, no firm) has its own simple screens at /my.
  if (c.firm.kind === 'user' && !c.impersonating) redirect('/my');
  if (!c.firm.onboardedAt && !c.impersonating && c.can('manage_settings') && !path.startsWith('/settings') && !path.startsWith('/clients/groups'))
    redirect('/onboarding');
  // Firm policy: 2FA required (§15) — members without it are sent to set it up.
  if (c.firm.settings.enforce_2fa && !c.user.twoFactorEnabled && !c.impersonating && !path.startsWith('/settings/security')) redirect('/settings/security?required=1');
  const data = await loadAppShell(c);
  return (
    <AppShell
      user={{ name: c.user.name, email: c.user.email, theme: c.user.theme }}
      firm={{ id: c.firmId, name: c.firm.name, status: c.firm.status }}
      firms={c.memberships.map((m) => ({ id: m.firm_id, name: m.firm_name }))}
      role={c.impersonating ? 'viewer (impersonating)' : c.role}
      reviewCount={data.review}
      badges={data.badges}
      notifications={data.notifications}
      canManageKeys={c.can('manage_settings')}
      superAdmin={c.superAdmin}
      banners={{ wa: data.wa, noAiKey: !c.firm.anthropicKeyEnc, awaitingKey: data.usage.awaitingKey, impersonating: c.impersonating }}
    >
      {children}
    </AppShell>
  );
}
