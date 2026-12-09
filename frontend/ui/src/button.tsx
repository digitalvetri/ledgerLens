import * as React from 'react';
import { cn } from './cn';

export type ButtonVariant = 'primary' | 'accent' | 'secondary' | 'ghost' | 'danger';
const variants: Record<ButtonVariant, string> = {
  primary: 'll-grad font-semibold shadow-[var(--shadow-card)]',
  accent: 'll-grad font-semibold shadow-[var(--shadow-card)]',
  secondary: 'bg-surface text-text border border-line-strong shadow-[var(--shadow-card)] hover:bg-surface-2',
  ghost: 'text-text-2 hover:bg-surface-2 hover:text-text',
  danger: 'bg-surface text-bad border border-line-strong hover:bg-bad-tint',
};
const sizes = { sm: 'h-9 px-3 text-[13px] gap-1.5', md: 'h-11 px-4 text-sm gap-2', lg: 'h-12 px-5 text-[15px] gap-2' };

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: keyof typeof sizes;
  loading?: boolean;
  kbd?: string;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', loading, kbd, className, children, disabled, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      disabled={disabled || loading}
      className={cn(
        'inline-flex select-none items-center justify-center whitespace-nowrap rounded-[var(--radius-sm)] font-medium',
        'transition-[background,opacity,filter,color,transform] duration-[var(--dur)] ease-[var(--ease)] active:translate-y-px',
        'outline-none focus-visible:ring-2 focus-visible:ring-gold focus-visible:ring-offset-2 focus-visible:ring-offset-bg',
        'disabled:cursor-not-allowed disabled:opacity-50',
        variants[variant],
        sizes[size],
        className,
      )}
      {...rest}
    >
      {kbd && (
        <kbd className="rounded border border-current/25 px-1 font-[family-name:var(--font-num)] text-[11px] leading-4 opacity-70">
          {kbd}
        </kbd>
      )}
      {loading ? <span className="size-3.5 animate-spin rounded-full border-2 border-current border-r-transparent" /> : null}
      {children}
    </button>
  );
});

export function ButtonLink({
  variant = 'secondary',
  size = 'md',
  className,
  ...rest
}: React.AnchorHTMLAttributes<HTMLAnchorElement> & { variant?: ButtonVariant; size?: keyof typeof sizes }) {
  return (
    <a
      className={cn(
        'inline-flex items-center justify-center whitespace-nowrap rounded-[var(--radius-sm)] font-medium transition-[background,opacity] duration-[var(--dur)]',
        variants[variant],
        sizes[size],
        className,
      )}
      {...rest}
    />
  );
}
