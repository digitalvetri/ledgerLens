'use client';
import * as React from 'react';
import { Command } from 'cmdk';
import { Dialog as D } from 'radix-ui';
import { Check, Copy, Maximize2, RotateCw, Search, ZoomIn, ZoomOut } from 'lucide-react';
import { cn } from './cn';

const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });

/** ₹1,23,456.50 in tabular mono. */
export function Amount({ paise, className, sign }: { paise: number | null | undefined; className?: string; sign?: 'in' | 'out' }) {
  return (
    <span className={cn('font-[family-name:var(--font-num)] tabular-nums', className)}>
      {paise == null ? '—' : `${sign === 'out' ? '−' : ''}${inr.format(paise / 100)}`}
    </span>
  );
}

/** UTR shown in groups of 4; copy button copies the raw digits. */
export function Utr({ value, copy = true, className }: { value: string | null | undefined; copy?: boolean; className?: string }) {
  const [done, setDone] = React.useState(false);
  if (!value) return <span className="text-text-3">—</span>;
  const grouped = value.replace(/(.{4})(?=.)/g, '$1 ');
  return (
    <span className={cn('inline-flex items-center gap-1 font-[family-name:var(--font-num)] tabular-nums', className)}>
      {grouped}
      {copy ? (
        <button
          type="button"
          aria-label="Copy UTR"
          className="grid size-7 place-items-center rounded text-text-3 hover:bg-surface-2 hover:text-text"
          onClick={(e) => {
            e.stopPropagation();
            void navigator.clipboard?.writeText(value);
            setDone(true);
            setTimeout(() => setDone(false), 1200);
          }}
        >
          {done ? <Check size={14} strokeWidth={1.5} /> : <Copy size={14} strokeWidth={1.5} />}
        </button>
      ) : null}
    </span>
  );
}

export function confidenceTone(c: number | null | undefined): 'neutral' | 'warn' | 'bad' {
  if (c == null) return 'warn';
  if (c >= 0.9) return 'neutral';
  if (c >= 0.7) return 'warn';
  return 'bad';
}

export function ConfidenceDot({ value }: { value: number | null | undefined }) {
  const tone = confidenceTone(value);
  const color = { neutral: 'bg-text', warn: 'bg-warn', bad: 'bg-bad' }[tone];
  const label = value == null ? 'no confidence' : `confidence ${value.toFixed(2)}`;
  return (
    <span className="inline-flex items-center gap-1 font-[family-name:var(--font-num)] text-[12px] tabular-nums text-text-3" title={label}>
      <span aria-hidden className={cn('inline-block size-2 rounded-full', color)} />
      <span className="sr-only">{label}</span>
      <span aria-hidden>{value == null ? '–' : value.toFixed(2)}</span>
    </span>
  );
}

/** Label + input + confidence dot + flag message (§14.6). Flagged fields get a tinted background. */
export function FieldWithConfidence({
  label,
  confidence,
  flag,
  flagTone = 'warn',
  children,
  htmlFor,
}: {
  label: string;
  confidence?: number | null;
  flag?: string | null;
  flagTone?: 'warn' | 'bad';
  children: React.ReactNode;
  htmlFor?: string;
}) {
  return (
    <div
      className={cn(
        'grid grid-cols-[96px_1fr_auto] items-center gap-x-3 gap-y-1 rounded-[var(--radius-sm)] px-2 py-1.5 sm:grid-cols-[112px_1fr_auto]',
        flag && (flagTone === 'bad' ? 'bg-bad-tint' : 'bg-warn-tint'),
      )}
    >
      <label htmlFor={htmlFor} className="text-[13px] font-medium text-text-2">
        {label}
      </label>
      <div className="min-w-0">{children}</div>
      <div className="w-12 text-right">{confidence !== undefined ? <ConfidenceDot value={confidence} /> : null}</div>
      {flag ? (
        <p className={cn('col-start-2 col-end-4 text-[12px] font-medium', flagTone === 'bad' ? 'text-bad' : 'text-warn')}>⚠ {flag}</p>
      ) : null}
    </div>
  );
}

/** Zoom / rotate / pan image viewer (§13.5). */
export function ImageViewer({ src, alt, className }: { src: string; alt: string; className?: string }) {
  const [z, setZ] = React.useState(1);
  const [r, setR] = React.useState(0);
  const [pos, setPos] = React.useState({ x: 0, y: 0 });
  const drag = React.useRef<{ x: number; y: number } | null>(null);
  React.useEffect(() => {
    setZ(1);
    setR(0);
    setPos({ x: 0, y: 0 });
  }, [src]);
  const btn = 'grid size-10 place-items-center rounded-[var(--radius-sm)] text-text-2 hover:bg-surface-2 hover:text-text';
  return (
    <div className={cn('relative flex min-h-0 flex-col overflow-hidden rounded-[var(--radius)] border border-line bg-surface-2', className)}>
      <div
        className="relative flex-1 cursor-grab touch-none overflow-hidden active:cursor-grabbing"
        onPointerDown={(e) => {
          drag.current = { x: e.clientX - pos.x, y: e.clientY - pos.y };
          (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
        }}
        onPointerMove={(e) => drag.current && z > 1 && setPos({ x: e.clientX - drag.current.x, y: e.clientY - drag.current.y })}
        onPointerUp={() => (drag.current = null)}
        onWheel={(e) => e.ctrlKey && setZ((v) => Math.min(5, Math.max(0.5, v - e.deltaY * 0.01)))}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={src}
          alt={alt}
          draggable={false}
          className="absolute inset-0 m-auto max-h-full max-w-full select-none object-contain transition-transform duration-[var(--dur)]"
          style={{ transform: `translate(${pos.x}px, ${pos.y}px) scale(${z}) rotate(${r}deg)` }}
        />
      </div>
      <div className="flex items-center justify-center gap-1 border-t border-line bg-surface px-2 py-1">
        <button type="button" className={btn} aria-label="Zoom in" onClick={() => setZ((v) => Math.min(5, v + 0.25))}>
          <ZoomIn size={18} strokeWidth={1.5} />
        </button>
        <button type="button" className={btn} aria-label="Zoom out" onClick={() => setZ((v) => Math.max(0.5, v - 0.25))}>
          <ZoomOut size={18} strokeWidth={1.5} />
        </button>
        <button type="button" className={btn} aria-label="Rotate" onClick={() => setR((v) => (v + 90) % 360)}>
          <RotateCw size={18} strokeWidth={1.5} />
        </button>
        <button
          type="button"
          className="flex h-10 items-center rounded-[var(--radius-sm)] px-3 text-[13px] font-medium text-text-2 hover:bg-surface-2 hover:text-text"
          onClick={() => {
            setZ(1);
            setR(0);
            setPos({ x: 0, y: 0 });
          }}
        >
          <Maximize2 size={16} strokeWidth={1.5} className="mr-1" /> Fit
        </button>
      </div>
    </div>
  );
}

export function QRPanel({ qr, status, hint }: { qr: string | null; status: React.ReactNode; hint?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-3">
      <div className="grid aspect-square w-full max-w-[280px] place-items-center rounded-[var(--radius)] border border-line bg-white p-4">
        {qr ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={qr} alt="WhatsApp link QR code" className="size-full object-contain" />
        ) : (
          <div role="status" className="ll-shimmer size-full rounded bg-surface-2" aria-label="Loading QR code" />
        )}
      </div>
      <div className="text-sm text-text-2" aria-live="polite">
        {status}
      </div>
      {hint}
    </div>
  );
}

export function StepWizard({ steps, current }: { steps: string[]; current: number }) {
  return (
    <ol className="flex flex-wrap items-center gap-x-2 gap-y-2 text-[13px]" aria-label="Progress">
      {steps.map((s, i) => (
        <li key={s} className="flex items-center gap-2" aria-current={i === current ? 'step' : undefined}>
          <span
            className={cn(
              'grid size-6 place-items-center rounded-full border text-[12px] font-semibold',
              i < current && 'border-text bg-text text-bg',
              i === current && 'border-text text-text',
              i > current && 'border-line-strong text-text-3',
            )}
          >
            {i < current ? <Check size={12} strokeWidth={2} /> : i + 1}
          </span>
          <span className={cn('font-medium', i === current ? 'text-text' : 'text-text-3')}>{s}</span>
          {i < steps.length - 1 ? <span aria-hidden className="mx-1 h-px w-6 bg-line-strong sm:w-10" /> : null}
        </li>
      ))}
    </ol>
  );
}

export function MobileCardList<T>({
  items,
  render,
  onSelect,
  keyOf,
  empty,
}: {
  items: T[];
  render: (t: T) => React.ReactNode;
  onSelect?: (t: T) => void;
  keyOf: (t: T) => string;
  empty?: React.ReactNode;
}) {
  if (!items.length) return <>{empty}</>;
  return (
    <ul className="divide-y divide-line rounded-[var(--radius)] border border-line bg-surface">
      {items.map((t) => (
        <li key={keyOf(t)}>
          <button type="button" className="block min-h-14 w-full px-4 py-3 text-left hover:bg-surface-2" onClick={() => onSelect?.(t)}>
            {render(t)}
          </button>
        </li>
      ))}
    </ul>
  );
}

export interface CommandItem {
  id: string;
  label: string;
  group: string;
  hint?: string;
  onSelect: () => void;
}

/** ⌘K command palette. */
export function CommandPalette({ items, open, onOpenChange }: { items: CommandItem[]; open: boolean; onOpenChange: (o: boolean) => void }) {
  React.useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        onOpenChange(!open);
      }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [open, onOpenChange]);
  const groups = [...new Set(items.map((i) => i.group))];
  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      <D.Portal>
        <D.Overlay className="ll-fade fixed inset-0 z-50 bg-black/30" />
        <D.Content className="ll-pop fixed left-1/2 top-[12vh] z-50 w-[min(600px,calc(100vw-32px))] -translate-x-1/2 overflow-hidden rounded-[var(--radius-lg)] border border-line bg-surface shadow-[var(--shadow-overlay)]">
          <D.Title className="sr-only">Command palette</D.Title>
          <D.Description className="sr-only">Search pages and actions</D.Description>
          <Command label="Command palette" className="flex flex-col">
            <div className="flex items-center gap-2 border-b border-line px-4">
              <Search size={16} strokeWidth={1.5} className="text-text-3" />
              <Command.Input autoFocus placeholder="Search pages, clients, actions…" className="h-12 flex-1 bg-transparent text-[15px] text-text outline-none placeholder:text-text-3" />
            </div>
            <Command.List className="max-h-[50vh] overflow-y-auto p-2">
              <Command.Empty className="px-3 py-6 text-center text-sm text-text-3">No results.</Command.Empty>
              {groups.map((g) => (
                <Command.Group key={g} heading={g} className="[&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:py-2 [&_[cmdk-group-heading]]:text-[12px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-[0.04em] [&_[cmdk-group-heading]]:text-text-3">
                  {items
                    .filter((i) => i.group === g)
                    .map((i) => (
                      <Command.Item
                        key={i.id}
                        value={`${i.label} ${i.hint ?? ''}`}
                        onSelect={() => {
                          onOpenChange(false);
                          i.onSelect();
                        }}
                        className="flex h-11 cursor-pointer items-center justify-between rounded-[var(--radius-sm)] px-3 text-sm text-text data-[selected=true]:bg-surface-2"
                      >
                        {i.label}
                        {i.hint ? <span className="text-[12px] text-text-3">{i.hint}</span> : null}
                      </Command.Item>
                    ))}
                </Command.Group>
              ))}
            </Command.List>
          </Command>
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}
