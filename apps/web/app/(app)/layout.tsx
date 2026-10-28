import { and, count, eq, transactions, waConnections } from '@ledgerlens/db';
import { AppShell } from '@/components/shell/app-shell';
import { requireFirm } from '@/lib/context';
import { usageFor } from '@/lib/usage';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';

export const dynamic = 'force-dynamic';

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const path = (await headers()).get('x-pathname') ?? '/dashboard';
  const c = await requireFirm('read', path);
  if (!c.firm.onboardedAt && !c.impersonating && c.can('manage_settings') && !path.startsWith('/settings') && !path.startsWith('/clients/groups'))
    redirect('/onboarding');
  // Firm policy: 2FA required (§15) — members without it are sent to set it up.
  if (c.firm.settings.enforce_2fa && !c.user.twoFactorEnabled && !c.impersonating && !path.startsWith('/settings/security')) redirect('/settings/security?required=1');
  const data = await c.db(async (tx) => {
    const [rc] = await tx.select({ n: count() }).from(transactions).where(and(eq(transactions.firmId, c.firmId), eq(transactions.reviewState, 'needs_review')));
    const conns = await tx.select({ status: waConnections.status }).from(waConnections).where(eq(waConnections.firmId, c.firmId));
    const usage = await usageFor(tx, c.firmId);
    return { review: rc?.n ?? 0, conns, usage };
  });
  const wa = data.conns.length === 0 ? 'not_connected' : data.conns.some((x) => x.status === 'banned') ? 'banned' : data.conns.some((x) => x.status === 'disconnected') ? 'disconnected' : 'none';
  return (
    <AppShell
      user={{ name: c.user.name, email: c.user.email, theme: c.user.theme }}
      firm={{ id: c.firmId, name: c.firm.name, status: c.firm.status }}
      firms={c.memberships.map((m) => ({ id: m.firm_id, name: m.firm_name }))}
      role={c.impersonating ? 'viewer (impersonating)' : c.role}
      reviewCount={data.review}
      canManageKeys={c.can('manage_settings')}
      superAdmin={c.superAdmin}
      banners={{ wa, noAiKey: !c.firm.anthropicKeyEnc, awaitingKey: data.usage.awaitingKey, impersonating: c.impersonating }}
    >
      {children}
    </AppShell>
  );
}
