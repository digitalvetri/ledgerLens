'use client';
import * as React from 'react';
import { Switch as S, Tabs as T } from 'radix-ui';
import { cn } from './cn';

export function Switch({
  checked,
  onCheckedChange,
  label,
  id,
  disabled,
}: {
  checked: boolean;
  onCheckedChange: (v: boolean) => void;
  label?: string;
  id?: string;
  disabled?: boolean;
}) {
  return (
    <span className="inline-flex items-center gap-2">
      <S.Root
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onCheckedChange}
        aria-label={label}
        className="relative inline-flex h-6 w-10 shrink-0 items-center rounded-full border border-line-strong bg-surface-2 transition-colors duration-[var(--dur)] data-[state=checked]:border-gold data-[state=checked]:bg-gold disabled:opacity-50"
      >
        <S.Thumb className="block size-[18px] translate-x-[2px] rounded-full bg-surface shadow-sm transition-transform duration-[var(--dur)] ease-[var(--ease)] data-[state=checked]:translate-x-[18px]" />
      </S.Root>
      {label ? (
        <label htmlFor={id} className="text-sm text-text-2">
          {label}
        </label>
      ) : null}
    </span>
  );
}

export function Tabs({
  value,
  onValueChange,
  tabs,
  children,
  className,
}: {
  value: string;
  onValueChange: (v: string) => void;
  tabs: { value: string; label: React.ReactNode }[];
  children?: React.ReactNode;
  className?: string;
}) {
  return (
    <T.Root value={value} onValueChange={onValueChange} className={className}>
      <T.List className="inline-flex max-w-full gap-1 overflow-x-auto rounded-full border border-line bg-surface p-1 shadow-[var(--shadow-card)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" aria-label="Sections">
        {tabs.map((t) => (
          <T.Trigger
            key={t.value}
            value={t.value}
            className="h-9 shrink-0 whitespace-nowrap rounded-full px-4 text-sm font-medium text-text-3 outline-none transition-colors duration-[var(--dur)] hover:text-text focus-visible:ring-2 focus-visible:ring-gold data-[state=active]:bg-surface-2 data-[state=active]:text-text data-[state=active]:shadow-[inset_0_0_0_1px_var(--line-strong)]"
          >
            {t.label}
          </T.Trigger>
        ))}
      </T.List>
      {children}
    </T.Root>
  );
}
export const TabPanel = T.Content;

export function Segmented<V extends string>({
  value,
  onChange,
  options,
  label,
  size = 'md',
}: {
  value: V;
  onChange: (v: V) => void;
  options: { value: V; label: React.ReactNode }[];
  label: string;
  size?: 'sm' | 'md';
}) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-full border border-line bg-surface-2 p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            'rounded-full px-3.5 font-medium transition-colors duration-[var(--dur)]',
            size === 'sm' ? 'h-8 text-[13px]' : 'h-10 text-sm',
            value === o.value ? 'bg-surface text-text shadow-sm' : 'text-text-3 hover:text-text',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function KeyboardHint({ keys, label }: { keys: string[]; label: string }) {
  return (
    <span className="inline-flex items-center gap-1 text-[12px] text-text-3">
      {keys.map((k) => (
        <kbd
          key={k}
          className="min-w-5 rounded border border-line-strong bg-surface px-1 text-center font-[family-name:var(--font-num)] text-[11px] leading-5 text-text-2"
        >
          {k}
        </kbd>
      ))}
      <span>{label}</span>
    </span>
  );
}
