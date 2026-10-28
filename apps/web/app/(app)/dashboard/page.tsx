import Link from 'next/link';
import { CheckCircle2, Inbox, Landmark, ScanLine } from 'lucide-react';
import { Suspense } from 'react';
import { and, captures, clientGroups, count, desc, eq, gte, lt, sql, transactions, waConnections, ne } from '@ledgerlens/db';
import { Card, CardHeader, Stat } from '@ledgerlens/ui';
import { requireFirm } from '@/lib/context';
import { periodLabel, resolvePeriod } from '@/lib/period';
import { usageFor } from '@/lib/usage';
import { PeriodSelect } from '@/components/common/period-select';
import { LiveFeed, type FeedItem } from './live-feed';
import { VolumeChart } from './volume-chart';
import { maskPhone } from '@/components/txn/format';

export const metadata = { title: 'Dashboard' };
export const dynamic = 'force-dynamic';

const nf = new Intl.NumberFormat('en-IN');

export default async function Dashboard({ searchParams }: { searchParams: Promise<{ period?: string }> }) {
  const sp = await searchParams;
  const c = await requireFirm('read', '/dashboard');
  const { period, current, start, end } = resolvePeriod(sp.period);
  const d = await c.db(async (tx) => {
    const inPeriod = and(eq(transactions.firmId, c.firmId), gte(transactions.createdAt, start), lt(transactions.createdAt, end));
    const [s] = await tx
      .select({
        total: count(),
        auto: sql<number>`count(*) filter (where ${transactions.reviewState} = 'auto_approved')::int`,
        review: sql<number>`count(*) filter (where ${transactions.reviewState} = 'needs_review')::int`,
        unmatched: sql<number>`count(*) filter (where ${transactions.reconState} = 'unmatched')::int`,
      })
      .from(transactions)
      .where(inPeriod);
    const [allReview] = await tx.select({ n: count() }).from(transactions).where(and(eq(transactions.firmId, c.firmId), eq(transactions.reviewState, 'needs_review')));
    const feed = await tx
      .select({ id: captures.id, at: captures.createdAt, status: captures.status, group: clientGroups.groupName, amount: transactions.amountPaise, review: transactions.reviewState, txnId: transactions.id })
      .from(captures)
      .innerJoin(clientGroups, eq(clientGroups.id, captures.clientGroupId))
      .leftJoin(transactions, eq(transactions.captureId, captures.id))
      .where(and(eq(captures.firmId, c.firmId), ne(captures.status, 'not_payment')))
      .orderBy(desc(captures.createdAt))
      .limit(12);
    const daily = await tx.execute(sql`
      select to_char(d, 'YYYY-MM-DD') as day, coalesce(n, 0)::int as n from generate_series(
        (now() at time zone 'Asia/Kolkata')::date - 29, (now() at time zone 'Asia/Kolkata')::date, interval '1 day') d
      left join (select (created_at at time zone 'Asia/Kolkata')::date as day, count(*) n from captures
        where firm_id = ${c.firmId} and created_at > now() - interval '31 days' and status <> 'not_payment' group by 1) x on x.day = d::date
      order by d`);
    const conns = await tx.select().from(waConnections).where(eq(waConnections.firmId, c.firmId)).orderBy(desc(waConnections.createdAt));
    const [groups] = await tx.select({ n: count() }).from(clientGroups).where(and(eq(clientGroups.firmId, c.firmId), eq(clientGroups.captureEnabled, true)));
    const usage = await usageFor(tx, c.firmId);
    return { s: s!, allReview: allReview!.n, feed, daily: daily as unknown as { day: string; n: number }[], conn: conns[0], groups: groups!.n, usage };
  });
  const pct = d.s.total ? ((d.s.auto / d.s.total) * 100).toFixed(1) : '0';
  const feed: FeedItem[] = d.feed.map((f) => ({ id: f.id, at: f.at.toISOString(), group: f.group, amountPaise: f.amount, review: f.review, status: f.status, txnId: f.txnId }));

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3 pb-5">
        <div>
          <h1 className="text-[26px] font-semibold tracking-tight">Dashboard</h1>
          <p className="mt-1 text-[14px] text-text-3">{c.firm.name} · today’s captures, review queue and bank matching</p>
        </div>
        <Suspense>
          <PeriodSelect value={period} current={current} />
        </Suspense>
      </div>
      {/* Mobile: gold review card first */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat icon={<ScanLine size={18} />} tone="indigo" label="Captured" value={nf.format(d.s.total)} sub={periodLabel(period)} className="order-2 lg:order-1" />
        <Stat icon={<CheckCircle2 size={18} />} tone="green" label="Auto-approved" value={nf.format(d.s.auto)} sub={`${pct}%`} className="order-3 lg:order-2" />
        <Stat
          icon={<Inbox size={18} />}
          tone="amber"
          label="Needs review"
          value={nf.format(d.allReview)}
          sub={d.allReview ? 'Oldest first' : 'All caught up'}
          className="order-1 col-span-2 lg:order-3 lg:col-span-1"
          action={
            <Link href="/review" className="inline-flex h-11 items-center rounded-[var(--radius-sm)] bg-gold px-4 text-sm font-medium text-on-brand shadow-sm sm:h-9">
              {d.allReview ? 'Start reviewing ▸' : 'Open queue'}
            </Link>
          }
        />
        <Stat icon={<Landmark size={18} />} tone="rose" label="Unmatched in bank" value={nf.format(d.s.unmatched)} sub={<Link className="underline underline-offset-2" href="/recon">Reconciliation</Link>} className="order-4" />
      </div>
      <div className="mt-4 grid gap-4 lg:grid-cols-[1fr_320px]">
        <Card>
          <CardHeader title="Live captures" />
          <LiveFeed initial={feed} />
        </Card>
        <div className="flex flex-col gap-4">
          <Card className="p-4">
            <div className="text-[13px] font-medium text-text-2">AI usage · {periodLabel(current)}</div>
            <div className="num mt-2 text-[28px] font-semibold leading-tight">{nf.format(d.usage.captures)}</div>
            <div className="text-[13px] text-text-3">
              screenshots read · {d.usage.haiku + d.usage.sonnet} AI calls · ≈ ${d.usage.costUsd.toFixed(2)} on your Anthropic account
            </div>
            {d.usage.awaitingKey ? <div className="mt-2 text-[13px] font-medium text-warn">{d.usage.awaitingKey} waiting for an API key</div> : null}
            <Link href="/settings/api-keys" className="mt-3 inline-block text-[13px] text-text-2 underline underline-offset-2">API keys</Link>
          </Card>
          <Card className="p-4">
            <div className="text-[13px] font-medium text-text-2">WhatsApp</div>
            {d.conn ? (
              <>
                <div className={`mt-2 font-medium ${d.conn.status === 'connected' ? 'text-ok' : 'text-bad'}`}>● {d.conn.status === 'connected' ? 'Connected' : d.conn.status === 'pending_qr' ? 'Waiting for scan' : 'Disconnected'}</div>
                <div className="num text-[13px] text-text-3">{maskPhone(d.conn.phoneNumber)}</div>
                <div className="mt-1 text-[13px] text-text-2">{d.groups} groups active</div>
              </>
            ) : (
              <p className="mt-2 text-sm text-text-2">
                Not connected. <Link className="underline" href="/settings/whatsapp">Connect a number</Link>
              </p>
            )}
          </Card>
        </div>
        <Card className="lg:col-span-1">
          <CardHeader title="Daily volume · last 30 days" />
          <div className="h-48 p-3">
            <VolumeChart data={d.daily} />
          </div>
        </Card>
      </div>
    </>
  );
}
