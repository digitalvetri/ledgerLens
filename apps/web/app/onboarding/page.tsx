import { redirect } from 'next/navigation';
import { desc, eq, waConnections } from '@ledgerlens/db';
import { getFirmContext, getSession, isSuperAdmin } from '@/lib/context';
import { loadGroupMapping } from '@/lib/data/groups';
import { OnboardingWizard } from './wizard';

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
  if (c.firm.onboardedAt) redirect('/dashboard');
  const { conn, mapping } = await c.db(async (tx) => {
    const [w] = await tx.select().from(waConnections).where(eq(waConnections.firmId, c.firmId)).orderBy(desc(waConnections.createdAt)).limit(1);
    return { conn: w ?? null, mapping: await loadGroupMapping(tx, c.firmId) };
  });
  const hasKey = !!c.firm.anthropicKeyEnc;
  const step = !hasKey ? 1 : conn?.status === 'connected' ? 3 : 2;
  return (
    <OnboardingWizard
      step={step}
      userName={s.user.name}
      firmName={c.firm.name}
      hasKey={hasKey}
      conn={conn ? { id: conn.id, status: conn.status, phoneNumber: conn.phoneNumber, lastSeenAt: conn.lastSeenAt?.toISOString() ?? null, qr: conn.lastQr } : null}
      mapping={mapping}
    />
  );
}
