import { brand } from '@ledgerlens/config/brand';

/** The notched "C" of the Capnero logo, in the current text colour. */
export function BrandGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 103 81" fill="currentColor" aria-hidden className={className}>
      <path d="M26 0h57q20 0 20 20v12H77V22H26z" />
      <path d="M0 22h26v36h51V48h26v13q0 20-20 20H20Q0 81 0 61z" />
    </svg>
  );
}

/** Logo badge + wordmark. */
export function BrandMark({ size = 'md' }: { size?: 'sm' | 'md' }) {
  return (
    <span className="inline-flex items-center gap-2.5 font-bold uppercase tracking-[0.06em] text-text">
      <span aria-hidden className={`ll-grad grid shrink-0 place-items-center rounded-[9px] ${size === 'sm' ? 'size-7' : 'size-8'}`}>
        <BrandGlyph className={size === 'sm' ? 'w-4' : 'w-[18px]'} />
      </span>
      {brand.name}
    </span>
  );
}
