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

  return (
    <div className="ll-rise flex flex-col gap-5">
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

      {/* Hero: dark brand half (status + actions) | light half (the firm's own numbers) */}
      <section className="relative grid overflow-hidden rounded-[var(--radius-lg)] bg-nav-bg shadow-[var(--shadow-card)] ring-1 ring-[var(--hero-line)] lg:grid-cols-[1.15fr_1fr]">
        <div
          aria-hidden
          className="pointer-events-none absolute -bottom-40 left-1/2 h-72 w-[70%] -translate-x-1/2 rounded-full bg-[radial-gradient(ellipse,color-mix(in_srgb,var(--nav-accent)_22%,transparent),transparent_70%)]"
        />
        <div className="relative p-6 text-nav-active sm:px-8 sm:py-7">
          <div className="relative">
            <div className="flex items-center gap-2 text-[12px] font-medium uppercase tracking-[0.12em] text-nav-accent">
              <span className="size-1.5 rounded-full bg-nav-accent" aria-hidden />
              {c.firm.name} · {periodLabel(period)}
            </div>
            <p className="mt-3 font-[family-name:var(--font-head)] text-[24px] font-semibold leading-snug sm:text-[28px]">
              {d.allReview ? (
                <>
                  <span className="text-nav-accent">{nf.format(d.allReview)}</span> screenshot
                  {d.allReview === 1 ? '' : 's'} waiting for your review
                </>
              ) : d.held ? (
                <>
                  <span className="text-nav-accent">{nf.format(d.held)}</span> {d.held === 1 ? 'entry is' : 'entries are'} held off the books
                  <span className="block text-nav-muted">A detail is missing or wrong. Fix {d.held === 1 ? 'it' : 'them'} to finish.</span>
                </>
              ) : (
                <>
                  All caught up.
                  <span className="block text-nav-muted">Every screenshot is checked.</span>
                </>
              )}
            </p>
            <div className="mt-5 flex flex-wrap gap-2.5">
              <Link
                href={!d.allReview && d.held ? '/review?show=held' : '/review'}
                className="group inline-flex h-10 items-center gap-2 rounded-[var(--radius-sm)] ll-grad px-4 text-[14px] font-semibold transition hover:-translate-y-0.5"
              >
                {d.allReview ? 'Start reviewing' : d.held ? 'Fix held entries' : 'Open Review'}
                <ArrowRight size={16} className="transition group-hover:translate-x-0.5" aria-hidden />
              </Link>
              <Link
                href="/auditos-books"
                className="inline-flex h-10 items-center gap-2 rounded-[var(--radius-sm)] border border-nav-line px-4 text-[14px] font-medium text-nav-active transition hover:-translate-y-0.5 hover:border-nav-accent"
              >
                Open Books
              </Link>
            </div>
          </div>
        </div>
        {/* The firm's own work, not its clients' money: clients' rupees live in each client's Ledger. */}
        <dl className="grid grid-cols-3 items-center relative divide-x divide-nav-line px-2 py-6 text-nav-active">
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
            <div key={k.label} className="flex flex-col items-center px-3 text-center">
              <k.icon size={20} className={k.warn ? 'text-warn' : 'text-nav-accent'} aria-hidden />
              <dd className="num mt-3 text-[34px] font-bold leading-none tracking-tight">{k.value}</dd>
              <dt className="mt-2 text-[12px] text-nav-muted">{k.label}</dt>
            </div>
          ))}
        </dl>
      </section>

      {/* Flow + attention */}
      <div className="grid gap-4 xl:grid-cols-[1.35fr_1fr]">
        <Card className="flex flex-col p-4 transition hover:shadow-[0_14px_32px_-20px_rgb(0_0_0/0.25)]">
          <div className="flex items-center justify-between gap-3">
            <h2 className="flex items-center gap-2.5 text-[17px] font-semibold">
              <span className="grid size-8 place-content-center rounded-[var(--radius-sm)] bg-ok/10 text-ok">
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
              return (
                <li
                  key={f.label}
                  className="group relative flex flex-col items-center justify-center rounded-[calc(var(--radius)+4px)] bg-ok/10 px-3 pb-4 pt-5 text-center shadow-[0_2px_10px_-6px_rgb(0_0_0/0.12)] transition duration-200 hover:-translate-y-0.5 hover:bg-ok/15 hover:shadow-[0_12px_24px_-14px_rgb(0_0_0/0.22)]"
                >
                  {i < flow.length - 1 ? (
                    <span
                      aria-hidden
                      className="absolute -right-[15px] top-1/2 z-10 hidden size-6 -translate-y-1/2 place-content-center rounded-full bg-surface text-ok shadow-sm sm:grid"
                    >
                      <ArrowRight size={13} />
                    </span>
                  ) : null}
                  <f.icon size={26} className="text-ok transition group-hover:scale-110" aria-hidden />
                  <div className="num mt-3 text-[28px] font-bold leading-none tracking-tight">
                    {nf.format(f.n)}
                  </div>
                  <div className="mt-2 text-[13px] font-semibold text-text">{f.label}</div>
                  <div className="text-[12px] text-text-3">{f.hint}</div>
                  <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-ok/15">
                    <div
                      className="h-full rounded-full bg-ok transition-[width] duration-700"
                      style={{ width: `${i === 0 ? (d.s.total ? 100 : 0) : share}%` }}
                    />
                  </div>
                </li>
              );
            })}
          </ol>
        </Card>
        <Card className="p-4 transition hover:shadow-[0_14px_32px_-20px_rgb(0_0_0/0.25)]">
          <div className="flex items-center justify-between gap-3">
            <h2 className="flex items-center gap-2.5 text-[17px] font-semibold">
              <span className="grid size-8 place-content-center rounded-[var(--radius-sm)] bg-warn/10 text-warn">
                <Inbox size={16} aria-hidden />
              </span>
              Needs your attention
            </h2>
            <span className="rounded-full bg-surface-2 px-2.5 py-1 text-[11px] font-medium text-text-3 ring-1 ring-line">
              {attention.reduce((a, x) => a + (x.tone === 'info' ? 0 : x.n), 0)
                ? 'tap to act'
                : 'nothing pending'}
            </span>
          </div>
          <ul className="mt-3 flex flex-col gap-2">
            {attention.map((a) => (
              <li key={a.label}>
                <Link
                  href={a.href}
                  className="group relative flex items-center gap-3 overflow-hidden rounded-[var(--radius)] border border-line bg-surface px-3 py-2.5 transition hover:-translate-y-0.5 hover:border-gold hover:bg-gold-tint/40 hover:shadow-[0_8px_20px_-14px_rgb(0_0_0/0.3)]"
                >
                  <span
                    aria-hidden
                    className={`absolute inset-y-2 left-0 w-1 rounded-r-full ${a.tone === 'info' ? 'bg-info' : a.n === 0 ? 'bg-ok' : a.tone === 'warn' ? 'bg-warn' : 'bg-bad'}`}
                  />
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
                  <span className="num min-w-9 rounded-[var(--radius-sm)] bg-surface-2 px-2 py-0.5 text-center text-[20px] font-semibold">
                    {nf.format(a.n)}
                  </span>
                  <span className="hidden items-center gap-1 rounded-full px-2.5 py-1 text-[13px] font-medium text-[var(--link)] ring-1 ring-line transition group-hover:bg-surface group-hover:ring-gold sm:inline-flex">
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
          <Card className="overflow-hidden transition hover:shadow-[0_14px_32px_-20px_rgb(0_0_0/0.25)]">
            <div className="flex items-center justify-between border-b border-line bg-gradient-to-r from-ok/5 to-transparent px-5 py-4">
              <h2 className="flex items-center gap-2.5 text-[17px] font-semibold">
                <span className="relative flex size-2.5" aria-hidden>
                  <span className="absolute inline-flex size-full animate-ping rounded-full bg-ok opacity-60" />
                  <span className="relative inline-flex size-2.5 rounded-full bg-ok" />
                </span>
                Live captures
              </h2>
              <Link
                href="/review"
                className="group inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[13px] font-medium text-[var(--link)] ring-1 ring-line transition hover:ring-gold"
              >
                Open Review{' '}
                <ArrowRight size={14} className="transition group-hover:translate-x-0.5" aria-hidden />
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
                className="group flex items-center gap-3 rounded-[var(--radius)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] transition hover:-translate-y-0.5 hover:border-gold hover:shadow-[0_12px_24px_-16px_rgb(0_0_0/0.3)]"
              >
                <span className="grid size-10 shrink-0 place-content-center rounded-[var(--radius-sm)] bg-gold-tint text-[var(--link)] transition group-hover:scale-105">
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
          <Card className="p-5 transition hover:-translate-y-0.5 hover:shadow-[0_14px_32px_-20px_rgb(0_0_0/0.25)]">
            <div className="flex items-baseline justify-between">
              <h2 className="flex items-center gap-2 text-[15px] font-semibold">
                <span className="grid size-7 place-content-center rounded-[var(--radius-sm)] bg-info/10 text-info">
                  <FileSpreadsheet size={14} aria-hidden />
                </span>
                Daily volume
              </h2>
              <span className="rounded-full bg-surface-2 px-2 py-0.5 text-[11px] text-text-3 ring-1 ring-line">
                last 30 days
              </span>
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

          <Card className="p-5 transition hover:-translate-y-0.5 hover:shadow-[0_14px_32px_-20px_rgb(0_0_0/0.25)]">
            <div className="flex items-center gap-3">
              <span className="grid size-10 place-content-center rounded-[var(--radius-sm)] bg-ok/10 text-ok">
                <WhatsAppGlyph size={20} />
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

          <Card className="p-5 transition hover:-translate-y-0.5 hover:shadow-[0_14px_32px_-20px_rgb(0_0_0/0.25)]">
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

/** WhatsApp logo mark (single colour, follows currentColor). */
function WhatsAppGlyph({ size = 24, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden>
      <path d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91c0 1.75.46 3.45 1.32 4.95L2.05 22l5.25-1.38a9.9 9.9 0 0 0 4.74 1.21c5.46 0 9.91-4.45 9.91-9.91S17.5 2 12.04 2Zm5.8 14.03c-.24.69-1.42 1.32-1.96 1.37-.5.05-.97.23-3.27-.68-2.77-1.09-4.52-3.92-4.66-4.1-.13-.18-1.11-1.48-1.11-2.82 0-1.34.7-2 .95-2.28.25-.27.54-.34.72-.34.18 0 .36 0 .52.01.17.01.39-.06.61.47.23.55.77 1.9.84 2.03.07.14.11.3.02.48-.09.18-.14.3-.27.46-.14.16-.29.36-.41.48-.14.14-.28.28-.12.56.16.27.71 1.17 1.52 1.9 1.05.93 1.93 1.22 2.2 1.36.27.14.43.11.59-.07.16-.18.68-.8.86-1.07.18-.27.36-.23.61-.14.25.09 1.59.75 1.86.89.27.14.45.2.52.32.07.11.07.66-.17 1.36Z" />
    </svg>
  );
}
