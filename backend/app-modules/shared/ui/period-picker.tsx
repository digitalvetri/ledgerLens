'use client';
import * as React from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { CalendarRange } from 'lucide-react';
import { Button, Input, Select } from '@ledgerlens/ui';
import { PERIOD_PRESETS, presetRange, type PeriodPreset } from '@ledgerlens/core/periods';

/**
 * Shared period picker (§7.1): presets + custom range. Writes `from`/`to` (YYYY-MM-DD) into the URL and drops the
 * old `period=YYYY-MM` param (still accepted when reading). Works with one hand on a phone: one select, two dates.
 */
export function PeriodPicker({ from, to, preset, label, className }: { from: string; to: string; preset: PeriodPreset; label: string; className?: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [custom, setCustom] = React.useState(preset === 'custom');
  const [f, setF] = React.useState(from);
  const [t, setT] = React.useState(to);
  React.useEffect(() => {
    setF(from);
    setT(to);
    setCustom(preset === 'custom');
  }, [from, to, preset]);

  const push = (nf: string, nt: string) => {
    const p = new URLSearchParams(params.toString());
    p.delete('period');
    p.set('from', nf);
    p.set('to', nt);
    router.push(`${pathname}?${p.toString()}`);
  };

  return (
    <div className={`flex flex-wrap items-center gap-2 ${className ?? ''}`}>
      <label className="sr-only" htmlFor="period-preset">Period</label>
      <div className="relative">
        <CalendarRange size={15} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-text-3" aria-hidden />
        <Select
          id="period-preset"
          aria-label="Period"
          className="h-10 min-w-44 pl-8 text-sm"
          value={custom ? 'custom' : preset}
          onChange={(e) => {
            const v = e.target.value as PeriodPreset;
            if (v === 'custom') {
              setCustom(true);
              return;
            }
            setCustom(false);
            const r = presetRange(v);
            push(r.from, r.to);
          }}
        >
          {PERIOD_PRESETS.map((p) => (
            <option key={p.value} value={p.value}>{p.label}</option>
          ))}
          <option value="custom">{preset === 'custom' ? `Custom: ${label}` : 'Custom range…'}</option>
        </Select>
      </div>
      {custom ? (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (f && t && f <= t) push(f, t);
          }}
        >
          <Input type="date" aria-label="From" className="h-10 w-40" value={f} max={t || undefined} onChange={(e) => setF(e.target.value)} />
          <span className="text-text-3">to</span>
          <Input type="date" aria-label="To" className="h-10 w-40" value={t} min={f || undefined} onChange={(e) => setT(e.target.value)} />
          <Button type="submit" size="sm" variant="secondary" className="h-10" disabled={!f || !t || f > t}>Show</Button>
        </form>
      ) : (
        <span className="num hidden text-[13px] text-text-3 sm:inline">{label}</span>
      )}
    </div>
  );
}
