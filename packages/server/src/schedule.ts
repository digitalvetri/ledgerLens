import { periodOf, periodRange } from '@ledgerlens/core';
import type { exportSchedules } from '@ledgerlens/db';

type Sched = typeof exportSchedules.$inferSelect;
export function isDue(s: Sched, now: Date) {
  const ist = new Date(now.getTime() + 330 * 60_000);
  const last = s.lastRunAt ? new Date(s.lastRunAt.getTime() + 330 * 60_000) : null;
  const sameDay = last && last.toISOString().slice(0, 10) === ist.toISOString().slice(0, 10);
  if (sameDay) return false;
  if (s.frequency === 'daily') return true;
  if (s.frequency === 'weekly') return ist.getUTCDay() === (s.weekday ?? 1);
  return ist.getUTCDate() === (s.dayOfMonth ?? 1);
}

/** Monthly → previous calendar month; weekly → previous 7 days; daily → yesterday (IST). */
export function previousPeriod(now: Date, f: Sched['frequency']) {
  if (f === 'monthly') {
    const cur = periodOf(now, 'Asia/Kolkata');
    const [y, m] = cur.split('-').map(Number) as [number, number];
    const prev = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
    return periodRange(prev, 'Asia/Kolkata');
  }
  const { start: today } = istDay(now);
  const days = f === 'weekly' ? 7 : 1;
  return { start: new Date(today.getTime() - days * 86_400_000), end: today };
}
function istDay(d: Date) {
  const ist = new Date(d.getTime() + 330 * 60_000);
  const start = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) - 330 * 60_000);
  return { start };
}
