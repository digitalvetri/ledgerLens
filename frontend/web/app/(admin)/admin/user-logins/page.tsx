import { requireSuperAdmin } from '@ledgerlens/modules/admin/server/admin';
import Link from 'next/link';
import { Activity, Bot, Link2, UserRound } from 'lucide-react';
import { loadUserLoginDashboard } from '@ledgerlens/modules/admin/server/user-logins';
import { DailyBars } from '@ledgerlens/modules/admin/ui/daily-bars';
import { usd } from '@ledgerlens/modules/admin/user-login-rows';
import { Card, EmptyState, Stat } from '@ledgerlens/ui';

export const metadata = { title: 'Admin · User login' };
export const dynamic = 'force-dynamic';

const nf = new Intl.NumberFormat('en-IN');
const more = 'text-[13px] font-medium text-gold-ink hover:underline';

export default async function UserLoginDashboard() {
  await requireSuperAdmin();
  const d = await loadUserLoginDashboard();
  const a = d.attention;
  const todo = [
    { n: a.failed, label: 'have files that could not be read', id: 'failed' },
    { n: a.kanakku, label: 'have a Kanakku connection problem', id: 'kanakku' },
    { n: a.cost, label: 'have a very high AI cost', id: 'cost' },
    { n: a.quiet, label: 'stopped using it (14 days)', id: 'quiet' },
    { n: a.never, label: 'signed up but never sent anything', id: 'never' },
  ].filter((x) => x.n);
  return (
    <>
      <div className="pb-6">
        <h1 className="text-[26px] font-semibold tracking-tight">User login</h1>
        <p className="mt-1 text-[14px] text-text-3">Businesses that keep their own books. Counts only, nothing from their books.</p>
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat icon={<UserRound size={18} />} tone="indigo" label="User accounts" value={nf.format(d.total)} sub={`New: ${d.newToday} today · ${d.newWeek} in 7 days · ${d.newMonth} this month`} action={<Link className={more} href="/admin/user-logins/users">See all</Link>} />
        <Stat icon={<Activity size={18} />} tone="green" label="Used in the last 7 days" value={nf.format(d.active7)} sub={`${d.active30} in 30 days · ${d.total - d.active30} not used in 30 days${d.blocked ? ` · ${d.blocked} blocked` : ''}`} />
        <Stat icon={<Bot size={18} />} tone="amber" label="AI cost this month" value={usd(d.costMonth)} sub={`${nf.format(d.sentMonth)} sent · ${nf.format(d.readMonth)} read by AI`} action={<Link className={more} href="/admin/user-logins/users#ai-cost">See each account</Link>} />
        <Stat icon={<Link2 size={18} />} tone="sky" label="Kanakku connected" value={nf.format(d.kanakku)} sub={`${d.total - d.kanakku - d.kanakkuProblem} not connected${d.kanakkuProblem ? ` · ${d.kanakkuProblem} with a problem` : ''}`} />
      </div>
      <div className="mt-6 grid gap-6 xl:grid-cols-2">
        <Card className="p-5">
          <h2 className="text-[16px] font-semibold">New accounts per day</h2>
          <p className="mb-4 text-[13px] text-text-3">Last 30 days</p>
          <div className="h-56"><DailyBars name="New accounts" color="#1F4FD1" data={d.daily.map((x) => ({ day: x.day, n: x.accounts }))} /></div>
        </Card>
        <Card className="p-5">
          <h2 className="text-[16px] font-semibold">Files and messages sent per day</h2>
          <p className="mb-4 text-[13px] text-text-3">Last 30 days, all User logins</p>
          <div className="h-56"><DailyBars name="Sent" color="#B8862B" data={d.daily.map((x) => ({ day: x.day, n: x.sent }))} /></div>
        </Card>
      </div>
      <div className="mt-6 grid gap-6 xl:grid-cols-2">
        <Card className="overflow-hidden">
          <div className="flex items-center justify-between border-b border-line px-5 py-4"><h2 className="text-[16px] font-semibold">Needs attention</h2><Link href="/admin/user-logins/attention" className={more}>Open</Link></div>
          {todo.length ? (
            <ul className="divide-y divide-line text-sm">
              {todo.map((x) => <li key={x.id}><Link href={`/admin/user-logins/attention#${x.id}`} className="flex gap-3 px-5 py-3 hover:bg-surface-2"><span className="num w-10 text-right font-semibold">{x.n}</span><span className="text-text-2">{x.label}</span></Link></li>)}
            </ul>
          ) : <EmptyState title="All good" body="No account needs attention." className="py-10" />}
        </Card>
        <Card className="overflow-hidden">
          <div className="border-b border-line px-5 py-4"><h2 className="text-[16px] font-semibold">Most used this month</h2></div>
          {d.top.length ? (
            <ul className="divide-y divide-line text-sm">
              {d.top.map((r) => (
                <li key={r.firmId} className="flex items-center gap-3 px-5 py-3">
                  <Link href={`/admin/user-logins/users/${r.firmId}`} className="min-w-0 flex-1 truncate font-medium hover:underline">{r.business}</Link>
                  <span className="num text-text-2">{nf.format(r.sentMonth)} sent</span><span className="num w-16 text-right text-text-3">{usd(r.aiCostUsd)}</span>
                </li>
              ))}
            </ul>
          ) : <EmptyState title="Nothing sent yet this month" body="The busiest accounts show up here." className="py-10" />}
        </Card>
      </div>
    </>
  );
}
