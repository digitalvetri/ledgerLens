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
        className="relative inline-flex h-6 w-10 shrink-0 items-center rounded-full border border-line-strong bg-surface-2 transition-colors duration-[var(--dur)] data-[state=checked]:border-text data-[state=checked]:bg-text disabled:opacity-50"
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
      <T.List className="flex gap-1 overflow-x-auto border-b border-line" aria-label="Sections">
        {tabs.map((t) => (
          <T.Trigger
            key={t.value}
            value={t.value}
            className="-mb-px h-11 whitespace-nowrap border-b-2 border-transparent px-3 text-sm font-medium text-text-3 transition-colors duration-[var(--dur)] hover:text-text data-[state=active]:border-text data-[state=active]:text-text"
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
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-[var(--radius-sm)] border border-line bg-surface-2 p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            'rounded-[5px] px-3 font-medium transition-colors duration-[var(--dur)]',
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
