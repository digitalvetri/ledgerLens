import * as React from 'react';
import { cn } from './cn';

export type Tone = 'neutral' | 'ok' | 'warn' | 'bad' | 'info' | 'gold';
const tones: Record<Tone, string> = {
  neutral: 'bg-surface-2 text-text-2 border-line',
  ok: 'bg-ok-tint text-ok border-transparent',
  warn: 'bg-warn-tint text-warn border-transparent',
  bad: 'bg-bad-tint text-bad border-transparent',
  info: 'bg-info-tint text-info border-transparent',
  gold: 'bg-gold-tint text-gold-ink border-transparent',
};

export function Badge({
  tone = 'neutral',
  className,
  children,
  icon,
}: {
  tone?: Tone;
  className?: string;
  children: React.ReactNode;
  icon?: React.ReactNode;
}) {
  return (
    <span
      className={cn(
        'inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-full border px-2 text-[12px] font-medium leading-none',
        tones[tone],
        className,
      )}
    >
      {icon}
      {children}
    </span>
  );
}

export function Dot({ tone = 'neutral', label }: { tone?: Tone; label?: string }) {
  const c: Record<Tone, string> = {
    neutral: 'bg-text',
    ok: 'bg-ok',
    warn: 'bg-warn',
    bad: 'bg-bad',
    info: 'bg-info',
    gold: 'bg-gold',
  };
  return <span role={label ? 'img' : undefined} aria-label={label} className={cn('inline-block size-2 rounded-full', c[tone])} />;
}
