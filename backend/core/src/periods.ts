/**
 * Any-period ranges for Books, Tally and Reports (§7.1). Dates are IST calendar days as YYYY-MM-DD, inclusive.
 * Financial year = 1 April – 31 March. Weeks start on Monday.
 */
export type PeriodPreset = 'this_week' | 'last_week' | 'this_month' | 'last_month' | 'this_quarter' | 'this_fy' | 'last_fy' | 'custom';
export const PERIOD_PRESETS: { value: Exclude<PeriodPreset, 'custom'>; label: string }[] = [
  { value: 'this_week', label: 'This week' },
  { value: 'last_week', label: 'Last week' },
  { value: 'this_month', label: 'This month' },
  { value: 'last_month', label: 'Last month' },
  { value: 'this_quarter', label: 'This quarter' },
  { value: 'this_fy', label: 'This FY (Apr–Mar)' },
  { value: 'last_fy', label: 'Last FY' },
];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DATE_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
export const isIsoDate = (s: string | null | undefined): s is string => !!s && DATE_RE.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));

const iso = (d: Date) => d.toISOString().slice(0, 10);
const utc = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d));
/** Today's IST calendar date as a UTC-midnight Date. */
export function istToday(now = new Date()): Date {
  const t = new Date(now.getTime() + 330 * 60_000);
  return utc(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate());
}
export const fyStartYear = (d: Date) => (d.getUTCMonth() >= 3 ? d.getUTCFullYear() : d.getUTCFullYear() - 1);

export function presetRange(p: Exclude<PeriodPreset, 'custom'>, now = new Date()): { from: string; to: string } {
  const t = istToday(now);
  const y = t.getUTCFullYear();
  const m = t.getUTCMonth();
  const dow = (t.getUTCDay() + 6) % 7; // Monday = 0
  switch (p) {
    case 'this_week':
      return { from: iso(utc(y, m, t.getUTCDate() - dow)), to: iso(utc(y, m, t.getUTCDate() - dow + 6)) };
    case 'last_week':
      return { from: iso(utc(y, m, t.getUTCDate() - dow - 7)), to: iso(utc(y, m, t.getUTCDate() - dow - 1)) };
    case 'this_month':
      return { from: iso(utc(y, m, 1)), to: iso(utc(y, m + 1, 0)) };
    case 'last_month':
      return { from: iso(utc(y, m - 1, 1)), to: iso(utc(y, m, 0)) };
    case 'this_quarter': {
      // Indian FY quarters: Apr–Jun, Jul–Sep, Oct–Dec, Jan–Mar (same calendar quarters).
      const q = Math.floor(m / 3) * 3;
      return { from: iso(utc(y, q, 1)), to: iso(utc(y, q + 3, 0)) };
    }
    case 'this_fy': {
      const s = fyStartYear(t);
      return { from: `${s}-04-01`, to: `${s + 1}-03-31` };
    }
    case 'last_fy': {
      const s = fyStartYear(t) - 1;
      return { from: `${s}-04-01`, to: `${s + 1}-03-31` };
    }
  }
}

/** "Nov 2026", "1–15 Nov 2026", "FY 2026-27", "Oct – Nov 2026", "28 Oct – 3 Nov 2026". */
export function rangeLabel(from: string, to: string): string {
  const [fy, fm, fd] = from.split('-').map(Number) as [number, number, number];
  const [ty, tm, td] = to.split('-').map(Number) as [number, number, number];
  const lastDay = new Date(Date.UTC(ty, tm, 0)).getUTCDate();
  if (fm === 4 && fd === 1 && tm === 3 && td === 31 && ty === fy + 1) return `FY ${fy}-${String(ty).slice(2)}`;
  if (fd === 1 && td === lastDay) {
    if (fy === ty && fm === tm) return `${MON[fm - 1]} ${fy}`;
    return fy === ty ? `${MON[fm - 1]} – ${MON[tm - 1]} ${fy}` : `${MON[fm - 1]} ${fy} – ${MON[tm - 1]} ${ty}`;
  }
  if (fy === ty && fm === tm) return `${fd}–${td} ${MON[fm - 1]} ${fy}`;
  return fy === ty ? `${fd} ${MON[fm - 1]} – ${td} ${MON[tm - 1]} ${fy}` : `${fd} ${MON[fm - 1]} ${fy} – ${td} ${MON[tm - 1]} ${ty}`;
}

/** Resolves URL params: from/to win; old period=YYYY-MM still works; else a preset (default this month). */
export function resolveRange(p: { from?: string | null; to?: string | null; period?: string | null; preset?: string | null }, now = new Date()) {
  if (isIsoDate(p.from) && isIsoDate(p.to) && p.from <= p.to) {
    const match = PERIOD_PRESETS.find((x) => {
      const r = presetRange(x.value, now);
      return r.from === p.from && r.to === p.to;
    });
    return { from: p.from, to: p.to, preset: (match?.value ?? 'custom') as PeriodPreset, label: rangeLabel(p.from, p.to) };
  }
  if (p.period && /^\d{4}-(0[1-9]|1[0-2])$/.test(p.period)) {
    const [y, m] = p.period.split('-').map(Number) as [number, number];
    const from = `${p.period}-01`;
    const to = iso(utc(y, m, 0));
    return resolveRange({ from, to }, now);
  }
  const preset = (PERIOD_PRESETS.some((x) => x.value === p.preset) ? p.preset : 'this_month') as Exclude<PeriodPreset, 'custom'>;
  const r = presetRange(preset, now);
  return { ...r, preset: preset as PeriodPreset, label: rangeLabel(r.from, r.to) };
}

/** IST day bounds as instants: [start of from, start of the day after to). */
export function rangeInstants(from: string, to: string): { start: Date; end: Date } {
  const start = new Date(`${from}T00:00:00+05:30`);
  const end = new Date(new Date(`${to}T00:00:00+05:30`).getTime() + 86_400_000);
  return { start, end };
}
