'use client';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Select } from '@ledgerlens/ui';
import { periodLabel, recentPeriods } from '../server/period';

export function PeriodSelect({ value, current }: { value: string; current: string }) {
  const router = useRouter();
  const path = usePathname();
  const params = useSearchParams();
  return (
    <Select
      aria-label="Period"
      className="h-9 w-36 text-sm"
      value={value}
      onChange={(e) => {
        const p = new URLSearchParams(params.toString());
        p.set('period', e.target.value);
        router.push(`${path}?${p.toString()}`);
      }}
    >
      {recentPeriods(current).map((p) => (
        <option key={p} value={p}>
          {periodLabel(p)}
        </option>
      ))}
    </Select>
  );
}
