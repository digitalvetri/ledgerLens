import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';

/**
 * A searchable dropdown that always opens BELOW the field (a native <select> opens upward when the page has no room
 * underneath). Type to filter; ↑/↓ to move, Enter to pick, Esc to close.
 */
export function PickList({ value, onChange, options, placeholder = 'Select…', className = '', testId }: {
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
  placeholder?: string;
  className?: string;
  testId?: string;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [hi, setHi] = useState(0);
  const [pos, setPos] = useState<{ left: number; top: number; width: number } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const current = options.find((o) => o.value === value);

  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return s ? options.filter((o) => o.label.toLowerCase().includes(s)) : options;
  }, [options, q]);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    // Fixed to the screen (so a scrolling table can't clip it); follow the field when the page scrolls or resizes.
    const place = () => {
      const r = box.current?.getBoundingClientRect();
      if (r) setPos({ left: r.left, top: r.bottom + 4, width: Math.max(r.width, 220) });
    };
    place();
    document.addEventListener('mousedown', close);
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      document.removeEventListener('mousedown', close);
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  }, [open]);

  useEffect(() => { list.current?.children[hi]?.scrollIntoView({ block: 'nearest' }); }, [hi]);

  const pick = (v: string) => { onChange(v); setOpen(false); setQ(''); };
  const start = () => { setOpen(true); setQ(''); setHi(Math.max(0, options.findIndex((o) => o.value === value))); };

  return (
    <div ref={box} className="relative">
      <input
        data-testid={testId}
        value={open ? q : current?.label ?? ''}
        placeholder={open ? 'Type to search…' : placeholder}
        onFocus={start}
        onClick={() => { if (!open) start(); }}
        onChange={(e) => { setQ(e.target.value); setHi(0); setOpen(true); }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); if (!open) start(); else setHi((h) => Math.min(h + 1, shown.length - 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(h - 1, 0)); }
          else if (e.key === 'Enter' && open) { e.preventDefault(); const o = shown[hi]; if (o) pick(o.value); }
          else if (e.key === 'Escape' || e.key === 'Tab') setOpen(false);
        }}
        className={`${className} pr-7 cursor-pointer`}
        autoComplete="off"
      />
      <ChevronDown size={14} className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-neutral-500" />
      {open && pos ? (
        <ul ref={list} style={{ position: 'fixed', left: pos.left, top: pos.top, width: pos.width }} className="z-50 max-h-64 overflow-y-auto rounded border border-neutral-300 bg-white py-1 shadow-lg">
          {shown.length === 0 ? <li className="px-3 py-1.5 text-13 text-neutral-500">No match</li> : null}
          {shown.map((o, i) => (
            <li
              key={o.value}
              onMouseDown={(e) => { e.preventDefault(); pick(o.value); }}
              onMouseEnter={() => setHi(i)}
              className={`cursor-pointer px-3 py-1.5 text-13 ${i === hi ? 'bg-gold/15 text-neutral-900' : 'text-neutral-700'} ${o.value === value ? 'font-semibold' : ''}`}
            >
              {o.label}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
