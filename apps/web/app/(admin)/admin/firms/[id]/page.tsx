import { notFound } from 'next/navigation';
import { periodOf } from '@ledgerlens/core/dates';
import { asc, eq, firms, memberships, system, user, withFirm } from '@ledgerlens/db';
import { FirmDetail } from './firm-detail';

export const metadata = { title: 'Admin · Firm' };
export const dynamic = 'force-dynamic';

export default async function AdminFirmPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id) || !(await system.firmExists(id))) notFound();
  const data = await withFirm(id, async (tx) => {
    const [f] = await tx.select().from(firms).where(eq(firms.id, id));
    const ms = await tx
      .select({ id: memberships.id, role: memberships.role, status: memberships.status, inviteEmail: memberships.inviteEmail, userId: user.id, name: user.name, email: user.email, banned: user.banned })
      .from(memberships)
      .leftJoin(user, eq(user.id, memberships.userId))
      .where(eq(memberships.firmId, id))
      .orderBy(asc(memberships.createdAt));
    return { f: f!, ms };
  });
  const overview = ((await system.adminFirmOverview(periodOf(new Date(), 'Asia/Kolkata'))) as unknown as { firm_id: string; captures_processed: number; ai_cost_micro_usd: string; wa_connected: number; wa_total: number }[]).find((r) => r.firm_id === id);
  return (
    <FirmDetail
      firm={{ id, name: data.f.name, slug: data.f.slug, status: data.f.status, gstin: data.f.gstin, hasKey: !!data.f.anthropicKeyEnc, keyHint: data.f.anthropicKeyHint, createdAt: data.f.createdAt.toISOString(), captures: overview?.captures_processed ?? 0, costUsd: Number(overview?.ai_cost_micro_usd ?? 0) / 1e6, wa: `${overview?.wa_connected ?? 0}/${overview?.wa_total ?? 0}` }}
      members={data.ms.filter((m) => m.status !== 'disabled').map((m) => ({ id: m.id, role: m.role, status: m.status, userId: m.userId, name: m.name ?? m.inviteEmail ?? '—', email: m.email ?? m.inviteEmail ?? '', banned: !!m.banned }))}
    />
  );
}
