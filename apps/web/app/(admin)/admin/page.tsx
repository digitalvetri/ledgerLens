import Link from 'next/link';
import { periodOf } from '@ledgerlens/core/dates';
import { appDb, count, eq, system, user } from '@ledgerlens/db';
import { Card, CardHeader, Stat } from '@ledgerlens/ui';
import { istDateTime } from '@/components/txn/format';

export const metadata = { title: 'Admin', robots: { index: false } };
export const dynamic = 'force-dynamic';

export default async function AdminOverview() {
  const period = periodOf(new Date(), 'Asia/Kolkata');
  const [st, log, [pending]] = await Promise.all([system.adminPlatformStats(period), system.adminPlatformAuditLog(12), appDb().select({ n: count() }).from(user).where(eq(user.approvalStatus, 'pending'))]);
  return (
    <>
      <h1 className="pb-5 text-2xl font-semibold">Overview</h1>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat accent={!!pending?.n} label="Waiting for approval" value={pending?.n ?? 0} sub={`${st.users} users · ${st.banned} banned`} action={<Link className="text-[13px] underline" href={pending?.n ? '/admin/users?filter=pending' : '/admin/users'}>{pending?.n ? 'Review registrations' : 'Manage users'}</Link>} />
        <Stat label="Firms" value={st.firms} sub={st.suspended ? `${st.suspended} suspended` : 'all active'} action={<Link className="text-[13px] underline" href="/admin/firms">Manage firms</Link>} />
        <Stat label="WhatsApp numbers connected" value={st.wa_connected} />
        <Stat label="Screenshots read this month" value={st.captures_month} sub={`≈ $${(Number(st.ai_cost_micro_usd) / 1e6).toFixed(2)} across firms' own AI keys`} />
      </div>
      <Card className="mt-6">
        <CardHeader title="Recent admin activity" action={<Link className="text-[13px] underline" href="/admin/audit">All</Link>} />
        <ul className="divide-y divide-line text-sm">
          {log.length ? log.map((r) => (
            <li key={r.id} className="flex flex-wrap gap-x-4 gap-y-1 px-4 py-2.5">
              <span className="num w-36 text-text-3">{istDateTime(new Date(r.created_at).toISOString())}</span>
              <span className="w-40 truncate">{r.actor ?? 'System'}</span>
              <span className="num">{r.action}</span>
              <span className="truncate text-text-3">{(r.meta as { email?: string; name?: string }).email ?? (r.meta as { name?: string }).name ?? ''}</span>
            </li>
          )) : <li className="px-4 py-6 text-text-3">No admin activity yet.</li>}
        </ul>
      </Card>
    </>
  );
}
