'use client';
import * as React from 'react';

const ROWS = [
  { t: '10:39', amt: '₹850.00', app: 'GPay', utr: '3300 5555 1212', ok: true },
  { t: '10:42', amt: '₹12,500.00', app: 'GPay', utr: '3301 1234 5678', ok: true },
  { t: '10:44', amt: '₹3,200.00', app: 'PhonePe', utr: '3301 9876 543_', ok: false },
  { t: '10:47', amt: '₹18,000.00', app: 'Paytm', utr: '3302 4411 0098', ok: true },
  { t: '10:51', amt: '₹4,999.00', app: 'BHIM', utr: '3302 7710 3321', ok: true },
];

/** Animated product mock for the hero (decorative; respects reduced motion via global CSS). */
export function FeedMock() {
  const [n, setN] = React.useState(3);
  React.useEffect(() => {
    const t = setInterval(() => setN((x) => (x >= ROWS.length ? 3 : x + 1)), 2200);
    return () => clearInterval(t);
  }, []);
  const rows = ROWS.slice(0, n).reverse();
  return (
    <div aria-hidden className="overflow-hidden rounded-[var(--radius-lg)] border border-line bg-surface shadow-[var(--shadow-overlay)]">
      <div className="flex items-center gap-2 border-b border-line px-4 py-2.5 text-[12px] text-text-3">
        <span className="size-2 rounded-full bg-ok" /> Live captures · Ravi Textiles – Accounts
      </div>
      <ul className="divide-y divide-line">
        {rows.map((r, i) => (
          <li key={r.t} className={`grid grid-cols-[48px_1fr_auto] items-center gap-3 px-4 py-3 text-sm sm:grid-cols-[52px_110px_80px_1fr_auto] ${i === 0 ? 'll-new' : ''}`}>
            <span className="num text-text-3">{r.t}</span>
            <span className="num text-right font-medium">{r.amt}</span>
            <span className="hidden text-text-2 sm:inline">{r.app}</span>
            <span className="num hidden text-text-2 sm:inline">{r.utr}</span>
            <span className={`rounded-full px-2 py-0.5 text-[12px] font-medium ${r.ok ? 'bg-ok-tint text-ok' : 'bg-warn-tint text-warn'}`}>{r.ok ? '✓ Auto-approved' : '! Review'}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
