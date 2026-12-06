import Link from 'next/link';
import {
  ArrowRight,
  BookOpenCheck,
  CheckCircle2,
  FileSpreadsheet,
  Inbox,
  Landmark,
  MessageCircle,
  ScanLine,
  Share2,
  Sparkles,
  UserCheck,
  Users,
} from 'lucide-react';
import { Suspense } from 'react';
import { Card } from '@ledgerlens/ui';
import { requireFirm } from '@ledgerlens/modules/shared/server/context';
import { periodLabel, resolvePeriod } from '@ledgerlens/modules/shared/server/period';
import { loadDashboard } from '@ledgerlens/modules/dashboard/server/dashboard-page';
import { PeriodSelect } from '@ledgerlens/modules/shared/ui/period-select';
import { LiveFeed, type FeedItem } from '@ledgerlens/modules/dashboard/ui/live-feed';
import { VolumeChart } from '@ledgerlens/modules/dashboard/ui/volume-chart';
import { maskPhone } from '@ledgerlens/modules/shared/ui/format';

export const metadata = { title: 'Dashboard' };
export const dynamic = 'force-dynamic';

const nf = new Intl.NumberFormat('en-IN');

function greeting() {
  const h = Number(
    new Intl.DateTimeFormat('en-IN', { hour: 'numeric', hour12: false, timeZone: 'Asia/Kolkata' }).format(
      new Date(),
    ),
  );
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

/** Ring showing the share of screenshots the AI approved on its own. */
function Ring({ pct }: { pct: number }) {
  const r = 46;
  const c = 2 * Math.PI * r;
  return (
    <svg viewBox="0 0 120 120" className="size-[112px] shrink-0 -rotate-90" aria-hidden>
      <circle cx="60" cy="60" r={r} fill="none" stroke="var(--hero-track)" strokeWidth="10" />
      <circle
        cx="60"
        cy="60"
        r={r}
        fill="none"
        stroke="var(--hero-accent)"
        strokeWidth="10"
        strokeLinecap="round"
        strokeDasharray={`${(c * pct) / 100} ${c}`}
      />
    </svg>
  );
}

export default async function Dashboard({ searchParams }: { searchParams: Promise<{ period?: string }> }) {
  const sp = await searchParams;
  const c = await requireFirm('read', '/dashboard');
  const { period, current, start, end } = resolvePeriod(sp.period);
  const d = await loadDashboard(c, start, end);
  const pct = d.s.total ? Math.round((d.s.auto / d.s.total) * 1000) / 10 : 0;
  const feed: FeedItem[] = d.feed;
  const first = c.user.name.split(' ')[0] || c.user.name;
  const today = new Intl.DateTimeFormat('en-IN', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'Asia/Kolkata',
  }).format(new Date());
  const total30 = d.daily.reduce((a, x) => a + x.n, 0);
  const busiest = d.daily.reduce<{ day: string; n: number } | null>(
    (b, x) => (!b || x.n > b.n ? x : b),
    null,
  );
  const reconciled = d.s.matched;

  const flow = [
    { icon: ScanLine, label: 'Captured', n: d.s.total, hint: 'screenshots read' },
    { icon: Sparkles, label: 'Auto-approved', n: d.s.auto, hint: `${pct}% by the AI` },
    { icon: UserCheck, label: 'Approved by you', n: d.s.approved, hint: 'checked in Review' },
    { icon: Landmark, label: 'Matched in bank', n: reconciled, hint: 'tied to a statement' },
  ];
  const attention = [
    {
      icon: Inbox,
      label: 'Needs review',
      n: d.allReview,
      sub: d.allReview ? 'Newest first' : 'All caught up',
      href: '/review',
      cta: 'Review',
      tone: 'warn' as const,
    },
    {
      icon: BookOpenCheck,
      label: 'Ready for a voucher',
      n: d.toVoucher,
      sub: d.toVoucher ? 'Approved screenshots, no voucher yet' : 'Every approved screenshot is in the books',
      href: '/data-entry',
      cta: 'Data entry',
      tone: 'warn' as const,
    },
    {
      icon: Share2,
      label: 'Client links on',
      n: d.links.n,
      sub: d.links.n
        ? `Opened ${nf.format(d.links.views)} time${d.links.views === 1 ? '' : 's'} by clients`
        : 'No client has a live link yet',
      href: '/reports',
      cta: 'Reports',
      tone: 'info' as const,
    },
  ];
  const quick = [
    { icon: Users, label: 'Clients', sub: 'Groups & contacts', href: '/clients' },
    { icon: BookOpenCheck, label: 'Data entry', sub: 'Vouchers & books', href: '/data-entry' },
    { icon: Share2, label: 'Reports', sub: 'Client live links', href: '/reports' },
    { icon: FileSpreadsheet, label: 'Exports', sub: 'Tally & Excel', href: '/exports' },
  ];

  return (
    <div className="flex flex-col gap-5">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="micro">{today}</div>
          <h1 className="mt-1 text-[26px] leading-tight">
            {greeting()}, {first}
          </h1>
        </div>
        <Suspense>
          <PeriodSelect value={period} current={current} />
        </Suspense>
      </div>

      {/* Hero */}
      <section className="relative overflow-hidden rounded-[var(--radius-lg)] bg-[image:var(--hero)] text-[var(--hero-fg)] shadow-[var(--shadow-card)] ring-1 ring-[var(--hero-line)]">
        <div
          aria-hidden
          className="pointer-events-none absolute -right-20 -top-28 size-72 rounded-full bg-[radial-gradient(circle,color-mix(in_srgb,var(--nav-accent)_28%,transparent),transparent_70%)]"
        />
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 bottom-0 h-1 bg-gradient-to-r from-transparent via-nav-accent to-transparent opacity-70"
        />
        <div className="relative grid gap-4 p-5 sm:px-6 sm:py-5 lg:grid-cols-[1fr_auto] lg:items-center">
          <div>
            <div className="text-[12px] font-medium uppercase tracking-[0.12em] text-[var(--hero-accent)]">
              {c.firm.name} · {periodLabel(period)}
            </div>
            <p className="mt-2 max-w-2xl font-[family-name:var(--font-head)] text-[21px] font-semibold leading-snug sm:text-[24px]">
              {d.allReview ? (
                <>
                  <span className="text-[var(--hero-accent)]">{nf.format(d.allReview)}</span> screenshot
                  {d.allReview === 1 ? '' : 's'} waiting for your review
                </>
              ) : (
                'All caught up. Every screenshot is checked.'
              )}
            </p>
            <div className="mt-4 flex flex-wrap gap-2.5">
              <Link
                href="/review"
                className="inline-flex h-10 items-center gap-2 rounded-[var(--radius-sm)] ll-grad px-4 text-[14px] font-semibold transition"
              >
                {d.allReview ? 'Start reviewing' : 'Open Review'} <ArrowRight size={16} aria-hidden />
              </Link>
              <Link
                href="/data-entry"
                className="inline-flex h-10 items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--hero-line)] px-4 text-[14px] font-medium text-[var(--hero-fg)] transition hover:bg-[var(--hero-panel)]"
              >
                Open Data entry
              </Link>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-5 rounded-[var(--radius)] bg-[var(--hero-panel)] px-5 py-4 ring-1 ring-[var(--hero-line)]">
            <div className="relative">
              <Ring pct={pct} />
              <div className="absolute inset-0 grid place-content-center text-center">
                <span className="num text-[18px] font-semibold leading-none">{pct}%</span>
                <span className="mt-1 text-[10px] leading-tight text-[var(--hero-muted)]">
                  auto
                  <br />
                  approved
                </span>
              </div>
            </div>
            {/* The firm's own work, not its clients' money: clients' rupees live in each client's Ledger. */}
            <dl className="grid gap-2.5">
              <div>
                <dt className="flex items-center gap-1.5 text-[12px] text-[var(--hero-muted)]">
                  <ScanLine size={14} className="text-ok" aria-hidden /> Read by the AI
                </dt>
                <dd className="num text-[17px] font-semibold">{nf.format(d.s.total)}</dd>
              </div>
              <div>
                <dt className="flex items-center gap-1.5 text-[12px] text-[var(--hero-muted)]">
                  <Inbox size={14} className="text-[var(--hero-accent)]" aria-hidden /> Waiting in Review
                </dt>
                <dd className="num text-[17px] font-semibold">{nf.format(d.allReview)}</dd>
              </div>
            </dl>
          </div>
        </div>
      </section>

      {/* Flow + attention */}
      <div className="grid gap-4 xl:grid-cols-[1.35fr_1fr]">
        <Card className="flex flex-col p-4">
          <div className="flex items-baseline justify-between">
            <h2 className="text-[17px] font-semibold">How {periodLabel(period)} flowed</h2>
            <span className="text-[12px] text-text-3">screenshot → books → bank</span>
          </div>
          <ol className="mt-3 grid flex-1 grid-cols-2 gap-3 sm:grid-cols-4">
            {flow.map((f, i) => (
              <li key={f.label} className="relative rounded-[var(--radius)] bg-surface-2 p-4">
                {i < flow.length - 1 ? (
                  <ArrowRight
                    aria-hidden
                    size={16}
                    className="absolute -right-[13px] top-1/2 z-10 hidden -translate-y-1/2 rounded-full bg-surface text-brass sm:block"
                  />
                ) : null}
                <span className="grid size-9 place-content-center rounded-full bg-gold-tint text-[var(--link)]">
                  <f.icon size={18} aria-hidden />
                </span>
                <div className="num mt-3 text-[26px] font-semibold leading-none">{nf.format(f.n)}</div>
                <div className="mt-1.5 text-[13px] font-semibold text-text">{f.label}</div>
                <div className="text-[12px] text-text-3">{f.hint}</div>
                <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-line">
                  <div
                    className="h-full rounded-full bg-gold"
                    style={{ width: `${d.s.total ? Math.min(100, (f.n / d.s.total) * 100) : 0}%` }}
                  />
                </div>
              </li>
            ))}
          </ol>
        </Card>
        <Card className="p-4">
          <div className="flex items-baseline justify-between">
            <h2 className="text-[17px] font-semibold">Needs your attention</h2>
            <span className="text-[12px] text-text-3">
              {attention.reduce((a, x) => a + (x.tone === 'info' ? 0 : x.n), 0)
                ? 'tap to act'
                : 'nothing pending'}
            </span>
          </div>
          <ul className="mt-3 flex flex-col gap-1.5">
            {attention.map((a) => (
              <li key={a.label}>
                <Link
                  href={a.href}
                  className="group flex items-center gap-3 rounded-[var(--radius)] border border-line px-3 py-2 transition hover:border-gold hover:bg-gold-tint/40"
                >
                  <span
                    className={`grid size-9 shrink-0 place-content-center rounded-[var(--radius-sm)] ${a.tone === 'info' ? 'bg-info-tint text-info' : a.n === 0 ? 'bg-ok-tint text-ok' : a.tone === 'warn' ? 'bg-warn-tint text-warn' : 'bg-bad-tint text-bad'}`}
                  >
                    {a.n === 0 && a.tone !== 'info' ? (
                      <CheckCircle2 size={19} aria-hidden />
                    ) : (
                      <a.icon size={19} aria-hidden />
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[14px] font-semibold">{a.label}</span>
                    <span className="block truncate text-[12px] text-text-3">{a.sub}</span>
                  </span>
                  <span className="num text-[22px] font-semibold">{nf.format(a.n)}</span>
                  <span className="hidden items-center gap-1 text-[13px] font-medium text-[var(--link)] sm:inline-flex">
                    {a.cta}{' '}
                    <ArrowRight size={14} className="transition group-hover:translate-x-0.5" aria-hidden />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      </div>

      {/* Live feed + side */}
      <div className="grid gap-4 lg:grid-cols-[1fr_340px]">
        <div className="flex flex-col gap-4">
          <Card className="overflow-hidden">
            <div className="flex items-center justify-between border-b border-line px-5 py-4">
              <h2 className="flex items-center gap-2.5 text-[17px] font-semibold">
                <span className="relative flex size-2.5" aria-hidden>
                  <span className="absolute inline-flex size-full animate-ping rounded-full bg-ok opacity-60" />
                  <span className="relative inline-flex size-2.5 rounded-full bg-ok" />
                </span>
                Live captures
              </h2>
              <Link
                href="/review"
                className="inline-flex items-center gap-1 text-[13px] font-medium text-[var(--link)] hover:underline"
              >
                Open Review <ArrowRight size={14} aria-hidden />
              </Link>
            </div>
            <LiveFeed initial={feed} />
          </Card>
          {/* Quick links */}
          <div className="grid grid-cols-2 gap-3">
            {quick.map((q) => (
              <Link
                key={q.href}
                href={q.href}
                className="group flex items-center gap-3 rounded-[var(--radius)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] transition hover:-translate-y-0.5 hover:border-gold"
              >
                <span className="grid size-10 shrink-0 place-content-center rounded-[var(--radius-sm)] bg-gold-tint text-[var(--link)]">
                  <q.icon size={19} aria-hidden />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[14px] font-semibold">{q.label}</span>
                  <span className="block truncate text-[12px] text-text-3">{q.sub}</span>
                </span>
                <ArrowRight
                  size={16}
                  className="text-text-3 transition group-hover:translate-x-0.5 group-hover:text-[var(--link)]"
                  aria-hidden
                />
              </Link>
            ))}
          </div>
        </div>

        <div className="flex flex-col gap-4">
          <Card className="p-5">
            <div className="flex items-baseline justify-between">
              <h2 className="text-[15px] font-semibold">Daily volume</h2>
              <span className="text-[12px] text-text-3">last 30 days</span>
            </div>
            <div className="mt-2 flex gap-6">
              <div>
                <div className="num text-[22px] font-semibold leading-tight">{nf.format(total30)}</div>
                <div className="text-[12px] text-text-3">screenshots</div>
              </div>
              {busiest && busiest.n ? (
                <div>
                  <div className="num text-[22px] font-semibold leading-tight">{busiest.n}</div>
                  <div className="text-[12px] text-text-3">
                    busiest ·{' '}
                    {new Date(busiest.day).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}
                  </div>
                </div>
              ) : null}
            </div>
            <div className="mt-3 h-32">
              <VolumeChart data={d.daily} />
            </div>
          </Card>

          <Card className="p-5">
            <div className="flex items-center gap-3">
              <span className="grid size-10 place-content-center rounded-[var(--radius-sm)] bg-gold-tint text-[var(--link)]">
                <MessageCircle size={19} aria-hidden />
              </span>
              <div className="min-w-0 flex-1">
                <h2 className="text-[15px] font-semibold">WhatsApp</h2>
                {d.conn ? (
                  <div className="num text-[12px] text-text-3">{maskPhone(d.conn.phoneNumber)}</div>
                ) : null}
              </div>
              {d.conn ? (
                <span
                  className={`rounded-full px-2.5 py-1 text-[12px] font-semibold ${d.conn.status === 'connected' ? 'bg-ok-tint text-ok' : d.conn.status === 'pending_qr' ? 'bg-warn-tint text-warn' : 'bg-bad-tint text-bad'}`}
                >
                  {d.conn.status === 'connected'
                    ? 'Connected'
                    : d.conn.status === 'pending_qr'
                      ? 'Waiting for scan'
                      : 'Disconnected'}
                </span>
              ) : null}
            </div>
            {d.conn ? (
              <div className="mt-3 flex items-center justify-between text-[13px]">
                <span className="text-text-2">
                  <b className="num font-semibold text-text">{d.groups}</b> groups active
                </span>
                {d.conn.status !== 'connected' ? (
                  <Link className="font-medium text-[var(--link)] hover:underline" href="/settings/whatsapp">
                    Connect →
                  </Link>
                ) : null}
              </div>
            ) : (
              <p className="mt-3 text-[13px] text-text-2">
                Not connected.{' '}
                <Link className="font-medium text-[var(--link)] hover:underline" href="/settings/whatsapp">
                  Connect a number →
                </Link>
              </p>
            )}
          </Card>

          <Card className="p-5">
            <div className="flex items-center gap-3">
              <span className="grid size-10 place-content-center rounded-[var(--radius-sm)] bg-[var(--chip-amber-bg)] text-[var(--chip-amber)]">
                <Sparkles size={19} aria-hidden />
              </span>
              <div className="flex-1">
                <h2 className="text-[15px] font-semibold">AI reading</h2>
                <div className="text-[12px] text-text-3">{periodLabel(current)}</div>
              </div>
              <span className="num text-[22px] font-semibold">{nf.format(d.usage.captures)}</span>
            </div>
            <div className="mt-3 text-[13px] text-text-2">
              {d.usage.haiku + d.usage.sonnet} AI calls · ≈ ${d.usage.costUsd.toFixed(2)} on your Anthropic
              account
            </div>
            {d.usage.awaitingKey ? (
              <div className="mt-2 text-[13px] font-medium text-warn">
                {d.usage.awaitingKey} waiting for an API key
              </div>
            ) : null}
            <Link
              href="/settings/api-keys"
              className="mt-2 inline-block text-[13px] font-medium text-[var(--link)] hover:underline"
            >
              API keys →
            </Link>
          </Card>
        </div>
      </div>
    </div>
  );
}
