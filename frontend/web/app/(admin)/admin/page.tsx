import { requireSuperAdmin } from '@ledgerlens/modules/admin/server/admin';
import Link from 'next/link';
import { Building2, ScanLine, Users } from 'lucide-react';
import { loadAdminOverview } from '@ledgerlens/modules/admin/server/admin-pages';
import { Badge, Card, EmptyState, Stat } from '@ledgerlens/ui';
import { istDateTime } from '@ledgerlens/modules/shared/ui/format';
import { GrowthChart } from '@ledgerlens/modules/admin/ui/growth-chart';

export const metadata = { title: 'Admin overview', robots: { index: false } };
export const dynamic = 'force-dynamic';

const nf = new Intl.NumberFormat('en-IN');

export default async function AdminOverview() {
  await requireSuperAdmin();
  const { st, log, growth, topFirms } = await loadAdminOverview();

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-3 pb-6">
        <div>
          <h1 className="text-[26px] font-semibold tracking-tight">Overview</h1>
          <p className="mt-1 text-[14px] text-text-3">Everything across Capnero at a glance.</p>
        </div>
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
        <Stat icon={<Users size={18} />} tone="indigo" label="All logins" value={nf.format(st.users)} sub={st.banned ? `${st.banned} banned` : 'all active'} action={<Link className="text-[13px] font-medium text-gold-ink hover:underline" href="/admin/users">See all logins →</Link>} />
        <Stat icon={<Building2 size={18} />} tone="sky" label="Organizations" value={nf.format(st.firms)} sub={st.suspended ? `${st.suspended} suspended` : 'all licences active'} action={<Link className="text-[13px] font-medium text-gold-ink hover:underline" href="/admin/firms">View organizations →</Link>} />
        <Stat icon={<ScanLine size={18} />} tone="green" label="Screenshots read this month" value={nf.format(st.captures_month)} sub={`≈ $${(Number(st.ai_cost_micro_usd) / 1e6).toFixed(2)} on firms’ own AI keys`} />
      </div>

      <div className="mt-6">
        <Card className="p-5">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h2 className="text-[16px] font-semibold">Growth · last 30 days</h2>
              <p className="text-[13px] text-text-3">New logins and organizations per day</p>
            </div>
          </div>
          <div className="h-64"><GrowthChart data={growth} /></div>
        </Card>
      </div>

      <div className="mt-6 grid gap-6 xl:grid-cols-2">
        <Card className="overflow-hidden">
          <div className="flex items-center justify-between border-b border-line px-5 py-4">
            <h2 className="text-[16px] font-semibold">Most active organizations</h2>
            <Link href="/admin/firms" className="text-[13px] font-medium text-gold-ink hover:underline">All</Link>
          </div>
          {topFirms.length ? (
            <ul className="divide-y divide-line">
              {topFirms.map((f) => (
                <li key={f.firm_id} className="flex items-center gap-3 px-5 py-3 text-sm">
                  <span className="grid size-9 place-items-center rounded-[10px] bg-[var(--chip-sky-bg)] text-[13px] font-semibold text-[var(--chip-sky)]" aria-hidden>{f.name.slice(0, 1).toUpperCase()}</span>
                  <Link href={`/admin/firms/${f.firm_id}`} className="min-w-0 flex-1 truncate font-medium hover:underline">{f.name}</Link>
                  {f.status !== 'active' ? <Badge tone="bad">{f.status}</Badge> : f.has_ai_key ? null : <Badge tone="warn">no AI key</Badge>}
                  <span className="num text-text-2">{nf.format(f.captures_processed)} read</span>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState title="No organizations yet" body="Create one from Organizations." className="py-10" />
          )}
        </Card>
        <Card className="overflow-hidden">
          <div className="flex items-center justify-between border-b border-line px-5 py-4">
            <h2 className="text-[16px] font-semibold">Recent admin activity</h2>
            <Link href="/admin/audit" className="text-[13px] font-medium text-gold-ink hover:underline">All</Link>
          </div>
          {log.length ? (
            <ul className="divide-y divide-line text-sm">
              {log.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-3">
                  <Badge>{r.what}</Badge>
                  <span className="min-w-0 break-words text-text-2">{r.details}</span>
                  <span className="num ml-auto text-[12px] text-text-3">{istDateTime(r.at)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState title="No activity yet" body="New users and organization changes show up here." className="py-10" />
          )}
        </Card>
      </div>
    </>
  );
}
