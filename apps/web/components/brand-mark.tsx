import { brand } from '@ledgerlens/config/brand';

/** Logo badge + wordmark (Modern SaaS style). */
export function BrandMark({ size = 'md' }: { size?: 'sm' | 'md' }) {
  return (
    <span className="inline-flex items-center gap-2.5 font-semibold tracking-tight text-text">
      <span aria-hidden className={`grid place-items-center rounded-[9px] bg-gold font-bold text-on-brand ${size === 'sm' ? 'size-7 text-[13px]' : 'size-8 text-[15px]'}`}>L</span>
      {brand.name}
    </span>
  );
}
