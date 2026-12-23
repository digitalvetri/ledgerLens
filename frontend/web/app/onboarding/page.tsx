import { redirect } from 'next/navigation';
import { getFirmContext, getSession, isSuperAdmin } from '@ledgerlens/modules/shared/server/context';
import { loadOnboarding } from '@ledgerlens/modules/whatsapp/server/onboarding';
import { OnboardingWizard } from '@ledgerlens/modules/auth/ui/onboarding-wizard';

export const metadata = { title: 'Set up your firm' };
export const dynamic = 'force-dynamic';

export default async function OnboardingPage() {
  const s = await getSession();
  if (!s) redirect('/sign-in?next=/onboarding');
  const c = await getFirmContext();
  // Platform admins don't create firms for themselves; they manage customer firms from /admin.
  if ('error' in c && isSuperAdmin(s.user)) redirect('/admin');
  if ('error' in c && c.error === 'pending') redirect('/pending');
  if ('error' in c) return <OnboardingWizard step={0} conn={null} mapping={null} userName={s.user.name} hasKey={false} />;
  if (c.firm.kind === 'user') redirect('/my');
  if (c.firm.onboardedAt) redirect('/dashboard');
  const { conn, mapping } = await loadOnboarding(c);
  const hasKey = !!c.firm.anthropicKeyEnc;
  const step = !hasKey ? 1 : conn?.status === 'connected' ? 3 : 2;
  return (
    <OnboardingWizard
      step={step}
      userName={s.user.name}
      firmName={c.firm.name}
      hasKey={hasKey}
      conn={conn}
      mapping={mapping}
    />
  );
}
