import Link from 'next/link';
import { redirect } from 'next/navigation';
import { requireSuperAdmin } from '@ledgerlens/modules/admin/server/admin';
import { loadUserLogin } from '@ledgerlens/modules/admin/server/user-logins';
import { UserLoginActions } from '@ledgerlens/modules/admin/ui/user-login-actions';
import { KANAKKU_LABEL, KANAKKU_TONE, STATE_LABEL, STATE_TONE, usd } from '@ledgerlens/modules/admin/user-login-rows';
import { istDate, istDateTime } from '@ledgerlens/modules/shared/ui/format';
import { Badge, Card, CardHeader, Stat } from '@ledgerlens/ui';

export const metadata = { title: 'Admin · User account' };
export const dynamic = 'force-dynamic';

const MON = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const K_STATUS = { active: 'Connected', confirm: 'Waiting for the user to confirm the business', reconnect: 'The user has to connect again', disconnected: 'Disconnected' } as const;

export default async function UserAccountPage({ params }: { params: Promise<{ id: string }> }) {
  const s = await requireSuperAdmin();
  const { id } = await params;
  const d = await loadUserLogin(id);
  if (!d) redirect('/admin/user-logins/users');
  const r = d.row;
  const line = (label: string, value: React.ReactNode) => <li className="flex justify-between gap-4 px-4 py-2.5"><span className="text-text-2">{label}</span><span className="num text-right">{value}</span></li>;
  return (
    <>
      <div className="flex flex-wrap items-center gap-3 pb-5">
        <Link href="/admin/user-logins/users" className="text-[13px] text-text-3 underline">User accounts</Link>
        <span className="text-text-3">/</span>
        <h1 className="text-[28px] font-semibold leading-[1.2] tracking-tight">{r.business}</h1>
        <Badge tone={STATE_TONE[r.state]}>{STATE_LABEL[r.state]}</Badge>
        <p className="w-full text-[13px] text-text-3">{r.name} · {r.email} · Joined {istDate(r.createdAt)} · {r.lastActive ? `Last active ${istDate(r.lastActive)}` : 'Never active'} · GSTIN {d.hasGstin ? 'added' : 'not added'}</p>
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Sent this month" value={r.sentMonth} sub={`${r.sentTotal} in all`} />
        <Stat label="Vouchers" value={r.vouchers} sub="in their books now" />
        <Stat label="AI cost this month" value={usd(r.aiCostUsd)} sub={`${usd(r.aiCostTotalUsd)} in all`} />
        <Stat label="Waiting in Review" value={r.review} sub={`${r.waiting} still being read`} />
      </div>
      <div className="mt-4 grid gap-4 lg:grid-cols-[1fr_340px]">
        <div className="flex flex-col gap-4">
          <Card className="overflow-x-auto">
            <CardHeader title="Use by month" />
            {d.months.length ? (
              <table className="w-full text-sm">
                <thead><tr className="border-b border-line bg-surface-2 text-left">{['Month', 'Sent', 'Read by AI', 'AI cost'].map((h) => <th key={h} className="micro px-4 py-2.5 font-medium">{h}</th>)}</tr></thead>
                <tbody className="divide-y divide-line">
                  {d.months.map((m) => <tr key={m.period}><td className="px-4 py-2.5">{MON[Number(m.period.slice(5)) - 1]} {m.period.slice(0, 4)}</td><td className="num px-4 py-2.5">{m.sent}</td><td className="num px-4 py-2.5">{m.read}</td><td className="num px-4 py-2.5">{usd(m.costUsd)}</td></tr>)}
                </tbody>
              </table>
            ) : <p className="px-4 py-6 text-sm text-text-3">Nothing sent yet.</p>}
            <p className="border-t border-line px-4 py-2.5 text-[12px] text-text-3">Items the user deleted are not counted in Sent. Read and AI cost stay as they were.</p>
          </Card>
          <Card>
            <CardHeader title="Problems" />
            {d.problems.length ? <ul className="divide-y divide-line text-sm">{d.problems.map((p) => <li key={p.reason} className="flex gap-4 px-4 py-2.5"><span className="num w-8 shrink-0 text-right font-medium">{p.n}</span><span className="text-text-2">{p.reason}</span></li>)}</ul> : <p className="px-4 py-6 text-sm text-text-3">Every file was read.</p>}
          </Card>
          <div className="grid gap-4 sm:grid-cols-2">
            <Card><CardHeader title="What they sent" /><ul className="divide-y divide-line text-sm">{line('Photos', d.sent.photos)}{line('Documents', d.sent.documents)}{line('Messages', d.sent.messages)}{line('Bank statements found', d.sent.statements)}</ul></Card>
            <Card>
              <CardHeader title="Kanakku" action={<Badge tone={KANAKKU_TONE[r.kanakku]}>{KANAKKU_LABEL[r.kanakku]}</Badge>} />
              {d.kanakku ? <ul className="divide-y divide-line text-sm">{line('Status', K_STATUS[d.kanakku.status])}{line('Last fetched', istDateTime(d.kanakku.lastFetched))}{line('Records taken', d.kanakku.taken)}{line('Records failed', d.kanakku.failed)}{d.kanakku.error ? line('Last error', d.kanakku.error) : null}</ul> : <p className="px-4 py-6 text-sm text-text-3">Never connected.</p>}
            </Card>
          </div>
        </div>
        <div className="flex flex-col gap-4"><UserLoginActions firmId={r.firmId} userId={r.userId} business={r.business} blocked={r.state === 'blocked' || r.state === 'paused'} isSelf={r.userId === s.user.id} /></div>
      </div>
    </>
  );
}
