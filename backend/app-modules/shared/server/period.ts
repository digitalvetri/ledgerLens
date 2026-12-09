import { periodOf, periodRange } from '@ledgerlens/core/dates';
import { resolveRange } from '@ledgerlens/core/periods';

const RE = /^\d{4}-(0[1-9]|1[0-2])$/;
/** @deprecated month-only; new screens use resolveRangeParams (§7.1). Kept so old links keep working. */
export function resolvePeriod(p?: string | null) {
  const current = periodOf(new Date(), 'Asia/Kolkata');
  const period = p && RE.test(p) ? p : current;
  return { period, current, ...periodRange(period, 'Asia/Kolkata') };
}

/** from/to (YYYY-MM-DD) win, then the old period=YYYY-MM, then a preset (default this month). */
export const resolveRangeParams = (sp: { from?: string; to?: string; period?: string; preset?: string }) => resolveRange(sp);

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const periodLabel = (p: string) => `${MON[Number(p.slice(5)) - 1]} ${p.slice(0, 4)}`;

export function recentPeriods(current: string, n = 12) {
  const [y, m] = current.split('-').map(Number) as [number, number];
  return Array.from({ length: n }, (_, i) => {
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  });
}
