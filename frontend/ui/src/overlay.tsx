'use client';
import * as React from 'react';
import { Dialog as D } from 'radix-ui';
import { X } from 'lucide-react';
import { cn } from './cn';

export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  trigger,
}: {
  open?: boolean;
  onOpenChange?: (o: boolean) => void;
  title: string;
  description?: string;
  children?: React.ReactNode;
  footer?: React.ReactNode;
  trigger?: React.ReactNode;
}) {
  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      {trigger ? <D.Trigger asChild>{trigger}</D.Trigger> : null}
      <D.Portal>
        <D.Overlay className="ll-fade fixed inset-0 z-50 bg-black/30" />
        <D.Content
          className="ll-pop fixed left-1/2 top-1/2 z-50 flex max-h-[85dvh] w-[min(560px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex-col rounded-[var(--radius-lg)] border border-line bg-surface shadow-[var(--shadow-overlay)]"
        >
          <div className="flex items-start justify-between gap-4 border-b border-line px-5 py-4">
            <div>
              <D.Title className="text-lg font-semibold text-text">{title}</D.Title>
              {description ? (
                <D.Description className="mt-1 text-sm text-text-2">{description}</D.Description>
              ) : (
                <D.Description className="sr-only">{title}</D.Description>
              )}
            </div>
            <D.Close className="grid size-9 place-items-center rounded-[var(--radius-sm)] text-text-3 hover:bg-surface-2" aria-label="Close">
              <X size={18} strokeWidth={1.5} />
            </D.Close>
          </div>
          <div className="overflow-y-auto px-5 py-4">{children}</div>
          {footer ? <div className="flex flex-wrap justify-end gap-2 border-t border-line px-5 py-3">{footer}</div> : null}
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}

/** Side sheet on desktop, bottom sheet on mobile (§13.5). */
export function Sheet({
  open,
  onOpenChange,
  title,
  children,
  footer,
  width = 520,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  width?: number;
}) {
  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      <D.Portal>
        <D.Overlay className="ll-fade fixed inset-0 z-50 bg-black/25" />
        <D.Content
          style={{ ['--sheet-w' as string]: `${width}px` }}
          className={cn(
            'fixed z-50 flex flex-col border-line bg-surface shadow-[var(--shadow-overlay)]',
            'inset-x-0 bottom-0 max-h-[90dvh] rounded-t-[var(--radius-lg)] border-t ll-sheet-up',
            'sm:inset-y-0 sm:left-auto sm:right-0 sm:max-h-none sm:w-[min(var(--sheet-w),100vw)] sm:rounded-none sm:border-l sm:border-t-0 sm:ll-sheet-left',
          )}
        >
          <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-3">
            <D.Title className="truncate text-[15px] font-semibold text-text">{title}</D.Title>
            <D.Description className="sr-only">{title}</D.Description>
            <D.Close className="grid size-10 place-items-center rounded-[var(--radius-sm)] text-text-3 hover:bg-surface-2" aria-label="Close">
              <X size={18} strokeWidth={1.5} />
            </D.Close>
          </div>
          <div className="flex-1 overflow-y-auto">{children}</div>
          {footer ? <div className="flex flex-wrap justify-end gap-2 border-t border-line px-5 py-3">{footer}</div> : null}
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}
