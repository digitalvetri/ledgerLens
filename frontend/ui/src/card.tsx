import * as React from 'react';
import { cn } from './cn';

export function Card({ className, accent, ...rest }: React.HTMLAttributes<HTMLDivElement> & { accent?: boolean }) {
  return (
    <div
      className={cn(
        'll-glass rounded-[var(--radius)] border shadow-[var(--shadow-card)]',
        accent ? 'border-gold/40 !bg-gold-tint' : 'border-line',
        className,
      )}
      {...rest}
    />
  );
}

export function CardHeader({ title, action, className }: { title: React.ReactNode; action?: React.ReactNode; className?: string }) {
  return (
    <div className={cn('flex items-center justify-between gap-3 border-b border-line px-4 py-3', className)}>
      <h2 className="text-[15px] font-semibold leading-[1.35] text-text">{title}</h2>
      {action}
    </div>
  );
}

export type ChipTone = 'indigo' | 'green' | 'amber' | 'rose' | 'sky';
const chipTones: Record<ChipTone, string> = {
  indigo: 'bg-[var(--chip-indigo-bg)] text-[var(--chip-indigo)]',
  green: 'bg-[var(--chip-green-bg)] text-[var(--chip-green)]',
  amber: 'bg-[var(--chip-amber-bg)] text-[var(--chip-amber)]',
  rose: 'bg-[var(--chip-rose-bg)] text-[var(--chip-rose)]',
  sky: 'bg-[var(--chip-sky-bg)] text-[var(--chip-sky)]',
};

/** Rounded icon chip used on stat cards and list rows. */
export function IconChip({ icon, tone = 'indigo', className }: { icon: React.ReactNode; tone?: ChipTone; className?: string }) {
  return <span aria-hidden className={cn('grid size-10 shrink-0 place-items-center rounded-[10px]', chipTones[tone], className)}>{icon}</span>;
}

export function Stat({
  label,
  value,
  sub,
  accent,
  action,
  icon,
  tone = 'indigo',
  className,
}: {
  label: string;
  value: React.ReactNode;
  sub?: React.ReactNode;
  accent?: boolean;
  action?: React.ReactNode;
  icon?: React.ReactNode;
  tone?: ChipTone;
  className?: string;
}) {
  return (
    <Card
      accent={accent}
      className={cn('group relative flex flex-col gap-1 overflow-hidden p-5 transition-colors duration-[var(--dur)] hover:border-line-strong', className)}
    >
      {/* soft brand glow in the corner + a hairline sheen on top — depth without noise */}
      <span aria-hidden className="pointer-events-none absolute inset-0 bg-[radial-gradient(90%_70%_at_100%_0%,var(--gold-tint),transparent_70%)] opacity-80 transition-opacity duration-300 group-hover:opacity-100" />
      <span aria-hidden className="pointer-events-none absolute inset-x-5 top-0 h-px bg-gradient-to-r from-transparent via-[var(--brass)]/40 to-transparent" />
      <div className="relative flex items-start justify-between gap-3">
        <span className={cn('text-[13px] font-medium', accent ? 'text-gold-ink' : 'text-text-2')}>{label}</span>
        {icon ? <IconChip icon={icon} tone={tone} /> : null}
      </div>
      <span
        className={cn(
          'relative font-[family-name:var(--font-num)] text-[28px] font-semibold leading-tight tracking-tight tabular-nums',
          accent ? 'text-gold-ink' : 'text-text',
        )}
      >
        {value}
      </span>
      {sub ? <span className={cn('relative text-[13px]', accent ? 'text-gold-ink/80' : 'text-text-3')}>{sub}</span> : null}
      {action ? <div className="relative mt-2">{action}</div> : null}
    </Card>
  );
}

export function PageHeader({
  title,
  meta,
  actions,
  className,
}: {
  title: React.ReactNode;
  meta?: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex flex-wrap items-center justify-between gap-3 pb-5', className)}>
      <div className="flex min-w-0 flex-col gap-1">
        <h1 className="truncate font-[family-name:var(--font-head)] text-[28px] font-semibold leading-[1.2] tracking-tight text-text">{title}</h1>
        {meta ? <div className="text-[13px] text-text-3">{meta}</div> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}
