import { requireSuperAdmin } from '@ledgerlens/modules/admin/server/admin';
import { loadUserLogins } from '@ledgerlens/modules/admin/server/user-logins';
import { UserLoginTable } from '@ledgerlens/modules/admin/ui/user-logins-view';
import { attention, HIGH_COST_USD, QUIET_DAYS } from '@ledgerlens/modules/admin/user-login-rows';
import { Card, EmptyState } from '@ledgerlens/ui';

export const metadata = { title: 'Admin · Needs attention' };
export const dynamic = 'force-dynamic';

const SHOWN = 50;

export default async function AttentionPage() {
  await requireSuperAdmin();
  const a = attention(await loadUserLogins());
  const parts = [
    { id: 'failed', title: 'Files that could not be read', note: 'Open the account to see the reasons.', rows: a.failed },
    { id: 'kanakku', title: 'Kanakku connection problem', note: 'The user has to connect again or confirm the business, or the last fetch failed.', rows: a.kanakku },
    { id: 'cost', title: 'Very high AI cost', note: `At least $${HIGH_COST_USD} this month and over three times the average. All users share your one AI key.`, rows: a.cost },
    { id: 'quiet', title: 'Stopped using it', note: `They used it before, but not in the last ${QUIET_DAYS} days.`, rows: a.quiet },
    { id: 'never', title: 'Never sent anything', note: 'Signed up more than a day ago, nothing sent and no voucher yet.', rows: a.never },
  ].filter((p) => p.rows.length);
  return (
    <>
      <div className="pb-6">
        <h1 className="text-[28px] font-semibold leading-[1.2] tracking-tight">Needs attention</h1>
        <p className="mt-1 text-[14px] text-text-3">User accounts to help or check. Blocked accounts are left out.</p>
      </div>
      {parts.length ? (
        <div className="flex flex-col gap-6">
          {parts.map((p) => (
            <section key={p.id} id={p.id} className="scroll-mt-20">
              <h2 className="text-[16px] font-semibold">{p.title} <span className="num font-normal text-text-3">({p.rows.length})</span></h2>
              <p className="mb-3 text-[13px] text-text-3">{p.note}</p>
              <Card className="overflow-x-auto"><UserLoginTable rows={p.rows.slice(0, SHOWN)} /></Card>
              {p.rows.length > SHOWN ? <p className="mt-2 text-[13px] text-text-3">Showing the first {SHOWN}.</p> : null}
            </section>
          ))}
        </div>
      ) : <Card><EmptyState title="All good" body="No account needs attention." /></Card>}
    </>
  );
}
