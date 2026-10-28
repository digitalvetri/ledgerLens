import Link from 'next/link';
import { UserCheck } from 'lucide-react';
import { appDb, desc, eq, user } from '@ledgerlens/db';
import { Badge, Card, EmptyState } from '@ledgerlens/ui';
import { istDateTime } from '@/components/txn/format';
import { ApproveButtons } from '../users/users-view';

export const metadata = { title: 'Approvals' };
export const dynamic = 'force-dynamic';

/** Self-registered accounts waiting for a super admin, plus recently rejected ones. */
export default async function Approvals() {
  const cols = { id: user.id, name: user.name, email: user.email, createdAt: user.createdAt };
  const [pending, rejected] = await Promise.all([
    appDb().select(cols).from(user).where(eq(user.approvalStatus, 'pending')).orderBy(desc(user.createdAt)),
    appDb().select(cols).from(user).where(eq(user.approvalStatus, 'rejected')).orderBy(desc(user.updatedAt)).limit(20),
  ]);
  return (
    <>
      <div className="pb-6">
        <h1 className="text-[26px] font-semibold tracking-tight">Approvals</h1>
        <p className="mt-1 text-[14px] text-text-3">People who registered on the website wait here. Accounts created by an organization owner don’t need approval.</p>
      </div>
      <Card className="overflow-hidden">
        <div className="flex items-center justify-between border-b border-line px-5 py-4">
          <h2 className="text-[16px] font-semibold">Waiting for approval</h2>
          <Badge tone={pending.length ? 'warn' : 'ok'}>{pending.length} pending</Badge>
        </div>
        {pending.length ? (
          <ul className="divide-y divide-line">
            {pending.map((u) => (
              <li key={u.id} className="flex flex-wrap items-center gap-4 px-5 py-4">
                <span className="grid size-10 place-items-center rounded-full bg-[var(--chip-amber-bg)] text-[13px] font-semibold text-[var(--chip-amber)]" aria-hidden>{u.name.slice(0, 1).toUpperCase()}</span>
                <div className="min-w-0 flex-1">
                  <Link href={`/admin/users/${u.id}`} className="font-medium hover:underline">{u.name}</Link>
                  <div className="text-[13px] text-text-3">{u.email} · registered {istDateTime(u.createdAt.toISOString())}</div>
                </div>
                <ApproveButtons id={u.id} />
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState icon={<UserCheck size={22} strokeWidth={1.5} />} title="No one is waiting" body="New registrations from the sign-up page will appear here. You'll also get an email when email is configured." />
        )}
      </Card>
      {rejected.length ? (
        <Card className="mt-6 overflow-hidden">
          <div className="border-b border-line px-5 py-4"><h2 className="text-[16px] font-semibold">Recently rejected</h2></div>
          <ul className="divide-y divide-line">
            {rejected.map((u) => (
              <li key={u.id} className="flex flex-wrap items-center gap-3 px-5 py-3 text-sm">
                <Link href={`/admin/users/${u.id}`} className="font-medium hover:underline">{u.name}</Link>
                <span className="text-text-3">{u.email}</span>
                <span className="ml-auto"><ApproveButtons id={u.id} approveOnly /></span>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </>
  );
}
