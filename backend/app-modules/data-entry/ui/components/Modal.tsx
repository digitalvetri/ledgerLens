import { useEffect, useRef, type ReactNode } from 'react';

/** Modal dialog, copied from AuditOS modules/workstation/components.tsx. */
export function Modal({
  open, title, onClose, children, footer, width = 'w-[560px]',
}: {
  open: boolean; title: string; onClose: () => void;
  children: ReactNode; footer?: ReactNode; width?: string;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  // Callers pass inline closers; keep the latest in a ref so the effects
  // below run on open/close only (not on every render — that would yank
  // focus back to the first field while typing).
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    // Focus moves into the dialog on open and returns to whatever opened it.
    const opener = document.activeElement as HTMLElement | null;
    const dialog = dialogRef.current;
    const first = dialog ? focusables(dialog).find((el) => !el.matches('[aria-label="Close"]')) : null;
    (first ?? dialog)?.focus();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { closeRef.current(); return; }
      if (e.key !== 'Tab' || !dialogRef.current) return;
      // Trap Tab inside the dialog.
      const items = focusables(dialogRef.current);
      if (!items.length) { e.preventDefault(); return; }
      const head = items[0];
      const tail = items[items.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && (active === head || !dialogRef.current.contains(active))) { e.preventDefault(); tail.focus(); }
      else if (!e.shiftKey && (active === tail || !dialogRef.current.contains(active))) { e.preventDefault(); head.focus(); }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      if (opener && document.contains(opener)) opener.focus();
    };
  }, [open]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center p-4 overflow-y-auto">
      <div className="fixed inset-0 bg-black/[0.32]" onClick={onClose} aria-hidden />
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`relative bg-white border border-neutral-200 rounded shadow-drawer ${width} max-w-full mt-8 focus:outline-none`}
      >
        <div className="h-10 px-4 flex items-center border-b border-neutral-200">
          <span className="text-13 font-medium text-neutral-900">{title}</span>
          <div className="flex-1" />
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="h-6 w-6 text-13 text-neutral-500 hover:text-neutral-900"
          >
            ✕
          </button>
        </div>
        <div className="p-4">{children}</div>
        {footer ? (
          <div className="px-4 py-3 border-t border-neutral-200 flex items-center justify-end gap-2">
            {footer}
          </div>
        ) : null}
      </div>
    </div>
  );
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
/** Visible, enabled, tabbable elements inside `root`, in DOM order. */
export function focusables(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null || el === document.activeElement);
}

export const textareaClass =
  'block w-full px-3 py-2 text-13 bg-white text-neutral-900 border border-neutral-200 rounded-lg focus:outline-none focus:border-primary/60 focus:ring-2 focus:ring-primary/10 transition-colors';
