/**
 * Coverage calendar (§6.2): which months of a financial year have a bank statement.
 * full = statements cover the whole month (quiet days of up to a week between lines are fine — a month's statement
 * starts at its first transaction, not on the 1st), partial = some days, none = nothing, future = not started yet.
 */
export type MonthState = 'full' | 'partial' | 'none' | 'future';
export interface MonthCell {
  key: string; // YYYY-MM
  label: string; // Apr
  long: string; // Apr 2026
  state: MonthState;
}

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const GAP_DAYS = 7;
const EDGE_DAYS = 6;
const DAY = 86_400_000;

/** IST calendar day number (days since epoch). */
export const istDay = (d: Date) => Math.floor((d.getTime() + 330 * 60_000) / DAY);
const dayOf = (y: number, m: number, d: number) => Math.floor(Date.UTC(y, m, d) / DAY);

export const fyMonths = (fy: number) =>
  Array.from({ length: 12 }, (_, i) => {
    const m = (3 + i) % 12;
    const y = i < 9 ? fy : fy + 1;
    return { y, m, key: `${y}-${String(m + 1).padStart(2, '0')}`, label: MON[m]!, long: `${MON[m]} ${y}` };
  });

type Interval = [number, number];

function merge(intervals: Interval[], gap: number): Interval[] {
  const s = [...intervals].sort((a, b) => a[0] - b[0]);
  const out: Interval[] = [];
  for (const iv of s) {
    const last = out.at(-1);
    if (last && iv[0] <= last[1] + gap) last[1] = Math.max(last[1], iv[1]);
    else out.push([iv[0], iv[1]]);
  }
  return out;
}

/** Month states for one account from its parsed statements' periods. */
export function accountCoverage(periods: { start: Date; end: Date }[], fy: number, now = new Date()): MonthState[] {
  const today = istDay(now);
  const raw: Interval[] = periods.map((p) => [istDay(p.start), istDay(p.end)]);
  const merged = merge(raw, GAP_DAYS);
  return fyMonths(fy).map(({ y, m }) => {
    const first = dayOf(y, m, 1);
    if (first > today) return 'future';
    const last = Math.min(dayOf(y, m + 1, 0), today);
    if (merged.some(([a, b]) => a <= first + EDGE_DAYS && b >= last - EDGE_DAYS)) return 'full';
    if (raw.some(([a, b]) => a <= last && b >= first)) return 'partial';
    return 'none';
  });
}

/** A client's month = every bank account full → full; any coverage → partial. */
export function combineCoverage(perAccount: MonthState[][], fy: number): MonthCell[] {
  return fyMonths(fy).map((mo, i) => {
    const states = perAccount.map((a) => a[i]!);
    let state: MonthState = 'none';
    if (states.length && states.every((s) => s === 'future')) state = 'future';
    else if (states.length && states.every((s) => s === 'full' || s === 'future')) state = 'full';
    else if (states.some((s) => s === 'full' || s === 'partial')) state = 'partial';
    else if (!states.length) {
      const now = new Date();
      state = dayOf(mo.y, mo.m, 1) > istDay(now) ? 'future' : 'none';
    }
    return { key: mo.key, label: mo.label, long: mo.long, state };
  });
}

export const accountCells = (states: MonthState[], fy: number): MonthCell[] => fyMonths(fy).map((mo, i) => ({ key: mo.key, label: mo.label, long: mo.long, state: states[i]! }));

export const ACTION_STATUSES = ['needs_mapping', 'needs_account', 'needs_password', 'awaiting_key', 'failed'] as const;
export type ActionStatus = (typeof ACTION_STATUSES)[number];

/**
 * Months (YYYY-MM) since Books begin that no statement of any of the client's accounts touches, up to its latest
 * statement: the months after that are simply not sent yet. Days are YYYY-MM-DD (IST).
 */
export function monthsWithoutStatement(booksFrom: string, periods: readonly { from: string; to: string }[]): string[] {
  const last = periods.reduce((m, p) => (p.to > m ? p.to : m), '').slice(0, 7);
  const out: string[] = [];
  let [y, m] = booksFrom.split('-').map(Number) as [number, number];
  for (let i = 0; i < 120; i++) {
    const k = `${y}-${String(m).padStart(2, '0')}`;
    if (k >= last) break;
    if (!periods.some((p) => p.from.slice(0, 7) <= k && p.to.slice(0, 7) >= k)) out.push(k);
    if (m === 12) { y++; m = 1; } else m++;
  }
  return out;
}

/** "Apr 2026 to Aug 2026, Nov 2026": months in a row are said as one stretch. */
export function monthStretches(months: readonly string[]): string {
  const no = (k: string) => Number(k.slice(0, 4)) * 12 + Number(k.slice(5, 7)) - 1;
  const say = (k: string) => `${MON[Number(k.slice(5, 7)) - 1]} ${k.slice(0, 4)}`;
  const runs: [string, string][] = [];
  for (const k of months) {
    const r = runs.at(-1);
    if (r && no(k) === no(r[1]) + 1) r[1] = k;
    else runs.push([k, k]);
  }
  return runs.map(([a, b]) => (a === b ? say(a) : `${say(a)} to ${say(b)}`)).join(', ');
}
