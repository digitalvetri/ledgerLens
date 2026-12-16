import Link from 'next/link';
import {
  ArrowRight,
  BookOpenCheck,
  CalendarDays,
  CheckCircle2,
  FileSpreadsheet,
  Inbox,
  Landmark,
  ScanLine,
  Share2,
  Sparkles,
  TriangleAlert,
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
    {
      icon: WhatsAppGlyph,
      label: 'Captured',
      n: d.s.total,
      hint: 'screenshots read',
    },
    {
      icon: Sparkles,
      label: 'Auto-approved',
      n: d.s.auto,
      hint: `${pct}% by the AI`,
    },
    {
      icon: CheckCircle2,
      label: 'Approved by you',
      n: d.s.approved,
      hint: 'checked in Review',
    },
    {
      icon: Landmark,
      label: 'Matched in bank',
      n: reconciled,
      hint: 'tied to a statement',
    },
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
      icon: TriangleAlert,
      label: 'Held, needs a fix',
      n: d.held,
      sub: d.held ? 'A detail is missing or wrong, so not in the books' : 'Nothing is held',
      href: '/review?show=held',
      cta: 'Fix',
      tone: 'warn' as const,
    },
    {
      icon: BookOpenCheck,
      label: 'Ready for a voucher',
      n: d.toVoucher,
      sub: d.toVoucher ? 'Approved screenshots, no voucher yet' : 'Every approved screenshot is in the books',
      href: '/auditos-books',
      cta: 'Books',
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
    { icon: BookOpenCheck, label: 'Books', sub: 'Vouchers & reports', href: '/auditos-books' },
    { icon: Share2, label: 'Reports', sub: 'Client live links', href: '/reports' },
    { icon: FileSpreadsheet, label: 'Exports', sub: 'Tally & Excel', href: '/exports' },
  ];

  const chip = 'shrink-0 rounded-full bg-surface-2 px-2.5 py-1 text-[12px] text-text-2 ring-1 ring-line';
  const textLink = 'font-medium text-[var(--link)] hover:underline';

  return (
    <div className="ll-rise flex flex-col gap-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[30px] leading-tight tracking-tight sm:text-[36px]">
            {greeting()}, {first}
          </h1>
          <div className="mt-1 text-[14px] text-text-2">{today}</div>
        </div>
        <Suspense>
          <PeriodSelect value={period} current={current} />
        </Suspense>
      </div>

      {/* Status: what to do now, with the firm's own numbers beside it (clients' rupees live in each client's Ledger) */}
      <section className="relative grid overflow-hidden rounded-[var(--radius-lg)] bg-nav-bg text-nav-active shadow-[var(--shadow-card)] ring-1 ring-[var(--hero-line)] lg:grid-cols-[1.5fr_1fr]">
        <div
          aria-hidden
          className="pointer-events-none absolute -left-24 -top-56 size-[420px] rounded-full bg-[radial-gradient(closest-side,color-mix(in_srgb,var(--nav-accent)_26%,transparent),transparent)]"
        />
        <div className="relative flex flex-col justify-center gap-5 p-6 sm:px-8">
          <div className="min-w-0">
            <div className="text-[13px] font-medium text-nav-accent">
              {c.firm.name} · {periodLabel(period)}
            </div>
            <p className="mt-2.5 font-[family-name:var(--font-head)] text-[28px] font-semibold leading-tight tracking-tight sm:text-[34px]">
              {d.allReview ? (
                <>
                  <span className="text-nav-accent">{nf.format(d.allReview)}</span> screenshot
                  {d.allReview === 1 ? '' : 's'} waiting for your review
                </>
              ) : d.held ? (
                <>
                  <span className="text-nav-accent">{nf.format(d.held)}</span>{' '}
                  {d.held === 1 ? 'entry is' : 'entries are'} held off the books
                </>
              ) : (
                <>All caught up.</>
              )}
            </p>
            {!d.allReview ? (
              <p className="mt-1 text-[15px] text-nav-muted">
                {d.held
                  ? `A detail is missing or wrong. Fix ${d.held === 1 ? 'it' : 'them'} to finish.`
                  : 'Every screenshot is checked.'}
              </p>
            ) : null}
          </div>
          <div className="flex shrink-0 flex-wrap gap-2.5">
            <Link
              href={!d.allReview && d.held ? '/review?show=held' : '/review'}
              className="group inline-flex h-10 items-center gap-2 rounded-[var(--radius-sm)] ll-grad px-4 text-[14px] font-semibold"
            >
              {d.allReview ? 'Start reviewing' : d.held ? 'Fix held entries' : 'Open Review'}
              <ArrowRight size={16} className="transition group-hover:translate-x-0.5" aria-hidden />
            </Link>
            <Link
              href="/auditos-books"
              className="inline-flex h-10 items-center rounded-[var(--radius-sm)] border border-nav-line px-4 text-[14px] font-medium text-nav-active transition hover:border-nav-accent"
            >
              Open Books
            </Link>
          </div>
        </div>
        <dl className="relative flex flex-col justify-center divide-y divide-nav-line border-t border-nav-line px-6 py-1.5 sm:px-8 lg:border-l lg:border-t-0">
          {[
            {
              icon: WhatsAppGlyph,
              label: 'WhatsApp groups live',
              value: nf.format(d.groups),
              warn: d.conn?.status !== 'connected',
            },
            { icon: ScanLine, label: 'Screenshots · last 30 days', value: nf.format(total30), warn: false },
            {
              icon: CalendarDays,
              label: busiest?.n
                ? `Busiest day · ${new Date(busiest.day).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}`
                : 'Busiest day',
              value: nf.format(busiest?.n ?? 0),
              warn: false,
            },
          ].map((k) => (
            <div key={k.label} className="flex flex-1 items-center gap-3 py-3.5">
              <k.icon
                size={19}
                className={`shrink-0 ${k.warn ? 'text-warn' : 'text-nav-accent'}`}
                aria-hidden
              />
              <dt className="min-w-0 flex-1 text-[14px] text-nav-muted">{k.label}</dt>
              <dd className="font-[family-name:var(--font-head)] tabular-nums text-[28px] font-semibold leading-none tracking-tight">
                {k.value}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      {/* Flow + attention */}
      <div className="grid gap-6 xl:grid-cols-[1.5fr_1fr]">
        <Card className="flex flex-col p-4 transition hover:shadow-[0_14px_32px_-20px_rgb(0_0_0/0.25)]">
          <div className="flex items-center justify-between gap-3">
            <h2 className="flex items-center gap-2.5 text-[17px] font-semibold">
              <span className="grid size-8 place-content-center rounded-[var(--radius-sm)] bg-gold/10 text-[var(--link)]">
                <ScanLine size={16} aria-hidden />
              </span>
              How {periodLabel(period)} flowed
            </h2>
            <span className="rounded-full bg-surface-2 px-2.5 py-1 text-[11px] font-medium text-text-3 ring-1 ring-line">
              screenshot → books → bank
            </span>
          </div>
          <ol className="mt-3 grid flex-1 grid-cols-2 gap-3 sm:grid-cols-4">
            {flow.map((f, i) => {
              const share = d.s.total ? Math.min(100, Math.round((f.n / d.s.total) * 100)) : 0;
              // One theme accent per stage: sky, violet, amber, blue.
              const tone = ['sky', 'rose', 'amber', 'indigo'][i]!;
              return (
                <li
                  key={f.label}
                  style={{ '--c': `var(--chip-${tone})` } as React.CSSProperties}
                  className="group relative flex flex-col items-center justify-center rounded-[calc(var(--radius)+4px)] bg-[color-mix(in_srgb,var(--c)_12%,transparent)] px-3 pb-4 pt-5 text-center shadow-[0_2px_10px_-6px_rgb(0_0_0/0.12)] transition duration-200 hover:-translate-y-0.5 hover:bg-[color-mix(in_srgb,var(--c)_18%,transparent)] hover:shadow-[0_12px_24px_-14px_rgb(0_0_0/0.22)]"
                >
                  {i < flow.length - 1 ? (
                    <span
                      aria-hidden
                      className="absolute -right-[15px] top-1/2 z-10 hidden size-6 -translate-y-1/2 place-content-center rounded-full bg-surface text-[var(--c)] shadow-sm sm:grid"
                    >
                      <ArrowRight size={13} />
                    </span>
                  ) : null}
                  <f.icon
                    size={32}
                    className="text-[var(--c)] transition group-hover:scale-110"
                    aria-hidden
                  />
                  <div className="font-[family-name:var(--font-head)] tabular-nums mt-4 text-[36px] font-bold leading-none tracking-tight">
                    {nf.format(f.n)}
                  </div>
                  <div className="mt-3 text-[15px] font-semibold text-text">{f.label}</div>
                  <div className="mt-0.5 text-[13px] text-text-3">{f.hint}</div>
                  <div className="mt-4 h-1.5 w-full overflow-hidden rounded-full bg-[color-mix(in_srgb,var(--c)_18%,transparent)]">
                    <div
                      className="h-full rounded-full bg-[var(--c)] transition-[width] duration-700"
                      style={{ width: `${i === 0 ? (d.s.total ? 100 : 0) : share}%` }}
                    />
                  </div>
                </li>
              );
            })}
          </ol>
        </Card>

        <Card className="flex flex-col overflow-hidden">
          <div className="flex items-center justify-between gap-3 px-5 pb-2 pt-4 sm:px-6">
            <h2 className="text-[19px] font-semibold">Needs your attention</h2>
            <span className={chip}>
              {attention.reduce((a, x) => a + (x.tone === 'info' ? 0 : x.n), 0)
                ? 'tap to act'
                : 'nothing pending'}
            </span>
          </div>
          <ul className="flex flex-1 flex-col divide-y divide-line">
            {attention.map((a) => {
              const tone = a.tone === 'info' ? 'text-info' : a.n === 0 ? 'text-ok' : 'text-warn';
              const Icon = a.n === 0 && a.tone !== 'info' ? CheckCircle2 : a.icon;
              return (
                <li key={a.label} className="flex flex-1">
                  <Link
                    href={a.href}
                    className="group flex flex-1 items-center gap-4 px-5 py-2.5 transition-colors hover:bg-surface-2 sm:px-6"
                  >
                    <Icon size={22} className={`shrink-0 ${tone}`} aria-hidden />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[15px] font-semibold">{a.label}</span>
                      <span className="block text-[13px] text-text-2">{a.sub}</span>
                    </span>
                    <span
                      className={`font-[family-name:var(--font-head)] tabular-nums text-[26px] font-semibold leading-none ${a.n && a.tone !== 'info' ? 'text-warn' : ''}`}
                    >
                      {nf.format(a.n)}
                    </span>
                    <span className="hidden w-[76px] items-center justify-end gap-1 text-[14px] font-medium text-[var(--link)] sm:inline-flex">
                      {a.cta}{' '}
                      <ArrowRight size={14} className="transition group-hover:translate-x-0.5" aria-hidden />
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </Card>
      </div>

      {/* Live captures + volume */}
      <div className="grid gap-6 xl:grid-cols-[1.5fr_1fr]">
        <Card className="overflow-hidden">
          <div className="flex items-center justify-between gap-3 px-5 pt-5 sm:px-6 sm:pt-6">
            <h2 className="flex items-center gap-2.5 text-[19px] font-semibold">
              <span className="relative flex size-2.5" aria-hidden>
                <span className="absolute inline-flex size-full animate-ping rounded-full bg-ok opacity-60 motion-reduce:animate-none" />
                <span className="relative inline-flex size-2.5 rounded-full bg-ok" />
              </span>
              Live captures
            </h2>
            <Link href="/review" className={`group inline-flex items-center gap-1 text-[14px] ${textLink}`}>
              Open Review{' '}
              <ArrowRight size={14} className="transition group-hover:translate-x-0.5" aria-hidden />
            </Link>
          </div>
          <LiveFeed initial={feed} />
        </Card>

        <Card className="flex flex-col p-5 sm:p-6">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-[19px] font-semibold">Daily volume</h2>
            <span className={chip}>last 30 days</span>
          </div>
          <div className="mt-4 flex gap-10">
            <div>
              <div className="font-[family-name:var(--font-head)] tabular-nums text-[30px] font-semibold leading-none">
                {nf.format(total30)}
              </div>
              <div className="mt-1.5 text-[13px] text-text-2">screenshots</div>
            </div>
            {busiest && busiest.n ? (
              <div>
                <div className="font-[family-name:var(--font-head)] tabular-nums text-[30px] font-semibold leading-none">
                  {busiest.n}
                </div>
                <div className="mt-1.5 text-[13px] text-text-2">
                  busiest ·{' '}
                  {new Date(busiest.day).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}
                </div>
              </div>
            ) : null}
          </div>
          <div className="mt-5 h-40 flex-1">
            <VolumeChart data={d.daily} />
          </div>
        </Card>
      </div>

      {/* Connections + where to go next */}
      <div className="grid gap-6 md:grid-cols-2 xl:grid-cols-[1fr_1fr_1.5fr]">
        <Card className="flex flex-col p-5 sm:p-6">
          <div className="flex items-start gap-3">
            <span className="mt-0.5 text-ok">
              <WhatsAppGlyph size={24} />
            </span>
            <div className="min-w-0 flex-1">
              <h2 className="text-[17px] font-semibold">WhatsApp</h2>
              {d.conn ? (
                <div className="font-[family-name:var(--font-head)] tabular-nums text-[13px] text-text-2">
                  {maskPhone(d.conn.phoneNumber)}
                </div>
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
            <div className="mt-auto flex items-baseline justify-between pt-6 text-[14px]">
              <span className="text-text-2">
                <b className="font-[family-name:var(--font-head)] tabular-nums mr-1 text-[30px] font-semibold leading-none text-text">
                  {d.groups}
                </b>{' '}
                groups active
              </span>
              {d.conn.status !== 'connected' ? (
                <Link className={textLink} href="/settings/whatsapp">
                  Connect →
                </Link>
              ) : null}
            </div>
          ) : (
            <p className="mt-auto pt-6 text-[14px] text-text-2">
              Not connected.{' '}
              <Link className={textLink} href="/settings/whatsapp">
                Connect a number →
              </Link>
            </p>
          )}
        </Card>

        <Card className="flex flex-col p-5 sm:p-6">
          <div className="flex items-start gap-3">
            <Sparkles size={22} className="mt-0.5 shrink-0 text-[var(--chip-amber)]" aria-hidden />
            <div className="flex-1">
              <h2 className="text-[17px] font-semibold">AI reading</h2>
              <div className="text-[13px] text-text-2">{periodLabel(current)}</div>
            </div>
            <span className="font-[family-name:var(--font-head)] tabular-nums text-[30px] font-semibold leading-none">
              {nf.format(d.usage.captures)}
            </span>
          </div>
          <div className="mt-auto pt-6 text-[14px] text-text-2">
            {d.usage.haiku + d.usage.sonnet} AI calls · ≈ ${d.usage.costUsd.toFixed(2)} on your Anthropic
            account
          </div>
          {d.usage.awaitingKey ? (
            <div className="mt-2 text-[14px] font-medium text-warn">
              {d.usage.awaitingKey} waiting for an API key
            </div>
          ) : null}
          <Link href="/settings/api-keys" className={`mt-2 self-start text-[14px] ${textLink}`}>
            API keys →
          </Link>
        </Card>

        <nav
          aria-label="Quick links"
          className="grid grid-cols-1 gap-px overflow-hidden rounded-[var(--radius-lg)] border border-line bg-line shadow-[var(--shadow-card)] sm:grid-cols-2 md:col-span-2 xl:col-span-1"
        >
          {quick.map((q) => (
            <Link
              key={q.href}
              href={q.href}
              className="group flex items-center gap-4 bg-surface px-5 py-5 transition-colors hover:bg-surface-2"
            >
              <q.icon size={22} className="shrink-0 text-[var(--link)]" aria-hidden />
              <span className="min-w-0 flex-1">
                <span className="block text-[15px] font-semibold">{q.label}</span>
                <span className="block text-[13px] text-text-2">{q.sub}</span>
              </span>
              <ArrowRight
                size={16}
                className="text-text-3 transition group-hover:translate-x-0.5 group-hover:text-[var(--link)]"
                aria-hidden
              />
            </Link>
          ))}
        </nav>
      </div>
    </div>
  );
}

/** WhatsApp logo mark (single colour, follows currentColor). */
function WhatsAppGlyph({ size = 24, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden>
      <path d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91c0 1.75.46 3.45 1.32 4.95L2.05 22l5.25-1.38a9.9 9.9 0 0 0 4.74 1.21c5.46 0 9.91-4.45 9.91-9.91S17.5 2 12.04 2Zm5.8 14.03c-.24.69-1.42 1.32-1.96 1.37-.5.05-.97.23-3.27-.68-2.77-1.09-4.52-3.92-4.66-4.1-.13-.18-1.11-1.48-1.11-2.82 0-1.34.7-2 .95-2.28.25-.27.54-.34.72-.34.18 0 .36 0 .52.01.17.01.39-.06.61.47.23.55.77 1.9.84 2.03.07.14.11.3.02.48-.09.18-.14.3-.27.46-.14.16-.29.36-.41.48-.14.14-.28.28-.12.56.16.27.71 1.17 1.52 1.9 1.05.93 1.93 1.22 2.2 1.36.27.14.43.11.59-.07.16-.18.68-.8.86-1.07.18-.27.36-.23.61-.14.25.09 1.59.75 1.86.89.27.14.45.2.52.32.07.11.07.66-.17 1.36Z" />
    </svg>
  );
}
