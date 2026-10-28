import * as React from 'react';
import { cn } from './cn';

export function Card({ className, accent, ...rest }: React.HTMLAttributes<HTMLDivElement> & { accent?: boolean }) {
  return (
    <div
      className={cn(
        'rounded-[var(--radius)] border bg-surface',
        accent ? 'border-gold/60 bg-gold-tint' : 'border-line',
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

export function Stat({
  label,
  value,
  sub,
  accent,
  action,
  className,
}: {
  label: string;
  value: React.ReactNode;
  sub?: React.ReactNode;
  accent?: boolean;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <Card accent={accent} className={cn('flex flex-col gap-1 p-4', className)}>
      <span className={cn('text-[13px] font-medium', accent ? 'text-gold-ink' : 'text-text-2')}>{label}</span>
      <span
        className={cn(
          'font-[family-name:var(--font-num)] text-[28px] font-semibold leading-tight tabular-nums',
          accent ? 'text-gold-ink' : 'text-text',
        )}
      >
        {value}
      </span>
      {sub ? <span className={cn('text-[13px]', accent ? 'text-gold-ink/80' : 'text-text-3')}>{sub}</span> : null}
      {action ? <div className="mt-2">{action}</div> : null}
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
        <h1 className="truncate text-2xl font-semibold leading-[1.25] text-text">{title}</h1>
        {meta ? <div className="text-[13px] text-text-3">{meta}</div> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}
