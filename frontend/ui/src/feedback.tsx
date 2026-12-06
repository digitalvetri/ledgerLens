'use client';
import * as React from 'react';
import { cn } from './cn';

export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={cn('ll-shimmer rounded-[var(--radius-sm)] bg-surface-2', className)} />;
}

export function EmptyState({
  icon,
  title,
  body,
  action,
  className,
}: {
  icon?: React.ReactNode;
  title: string;
  body: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex flex-col items-center gap-3 px-6 py-14 text-center', className)}>
      {icon ? <div className="grid size-12 place-items-center rounded-full border border-line bg-surface-2 text-text-2">{icon}</div> : null}
      <h3 className="text-[18px] font-semibold leading-[1.35] text-text">{title}</h3>
      <div className="max-w-md text-[15px] leading-[1.55] text-text-2">{body}</div>
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}

export function Banner({
  tone,
  children,
  action,
  className,
}: {
  tone: 'warn' | 'bad' | 'info';
  children: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}) {
  const t = { warn: 'bg-warn-tint text-warn', bad: 'bg-bad-tint text-bad', info: 'bg-info-tint text-info' }[tone];
  return (
    <div role={tone === 'bad' ? 'alert' : 'status'} className={cn('flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-[13px] font-medium', t, className)}>
      <span>{children}</span>
      {action}
    </div>
  );
}

export function UsageMeter({ used, quota, label = 'Usage', sub }: { used: number; quota: number; label?: string; sub?: string }) {
  const pct = quota > 0 ? Math.min(100, Math.round((used / quota) * 100)) : 0;
  const fmt = new Intl.NumberFormat('en-IN');
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[13px] font-medium text-text-2">{label}</span>
        <span className="font-[family-name:var(--font-num)] text-sm tabular-nums text-text">
          {fmt.format(used)} / {fmt.format(quota)}
        </span>
      </div>
      <div
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={quota}
        aria-valuenow={used}
        className="h-2 overflow-hidden rounded-full bg-surface-2"
      >
        <div
          className={cn('h-full rounded-full transition-[width] duration-500', pct >= 100 ? 'bg-bad' : pct >= 80 ? 'bg-warn' : 'bg-gold')}
          style={{ width: `${pct}%` }}
        />
      </div>
      <div className="flex justify-between text-[12px] text-text-3">
        <span>{pct}% used</span>
        {sub ? <span>{sub}</span> : null}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Toast
type ToastItem = { id: number; text: string; tone?: 'ok' | 'bad' | 'info'; action?: { label: string; onClick: () => void } };
const ToastCtx = React.createContext<(t: Omit<ToastItem, 'id'>) => void>(() => {});
export const useToast = () => React.useContext(ToastCtx);

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = React.useState<ToastItem[]>([]);
  const push = React.useCallback((t: Omit<ToastItem, 'id'>) => {
    const id = Date.now() + Math.random();
    setItems((s) => [...s.slice(-3), { ...t, id }]);
    setTimeout(() => setItems((s) => s.filter((x) => x.id !== id)), t.action ? 6000 : 3500);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-20 z-[60] flex flex-col items-center gap-2 px-4 sm:bottom-6 sm:items-end sm:pr-6">
        {items.map((t) => (
          <div
            key={t.id}
            className={cn(
              'll-pop pointer-events-auto flex min-h-11 max-w-sm items-center gap-3 rounded-[var(--radius)] border border-line bg-text px-4 py-2 text-sm text-bg shadow-[var(--shadow-overlay)]',
            )}
          >
            <span>{t.text}</span>
            {t.action ? (
              <button
                className="ml-auto h-9 rounded px-2 font-semibold underline underline-offset-2"
                onClick={() => {
                  t.action?.onClick();
                  setItems((s) => s.filter((x) => x.id !== t.id));
                }}
              >
                {t.action.label}
              </button>
            ) : null}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}
