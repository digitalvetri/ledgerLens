/**
 * "Send the report link on WhatsApp by itself": every week (on a weekday), or every 1, 2, 3 or 12 months on a day of
 * the month (a day past the month's end means its last day; yearly also picks the month). Pure date maths on IST
 * calendar dates (YYYY-MM-DD).
 */
export const LINK_EVERY = [0, 1, 2, 3, 12] as const;
/** 0 = every week; otherwise every so many months. */
export type LinkEvery = (typeof LINK_EVERY)[number];
export const isLinkEvery = (n: unknown): n is LinkEvery => LINK_EVERY.includes(n as LinkEvery);

export interface LinkSchedule {
  every: LinkEvery;
  /** Weekly: 1 (Mon) – 7 (Sun). Otherwise the day of the month, 1–31. */
  day: number;
  /** Yearly: the month, 1–12. */
  month?: number | null;
  /** The day the schedule was set: nothing is sent for dates before it. */
  from: string;
  lastSent: string | null;
}

/** Sends start at 9 AM IST, never at night. */
export const LINK_SEND_HOUR_IST = 9;

const ymd = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const utc = (d: string) => new Date(`${d}T00:00:00Z`);

/** The k-th scheduled date counted from the period the schedule was set in. */
function dateAt(s: LinkSchedule, k: number): string {
  if (s.every === 0) {
    const f = utc(s.from);
    const wd = ((f.getUTCDay() + 6) % 7) + 1; // 1 = Mon … 7 = Sun
    const first = (s.day - wd + 7) % 7;
    return new Date(f.getTime() + (first + 7 * k) * 86_400_000).toISOString().slice(0, 10);
  }
  const [y, m] = s.from.split('-').map(Number) as [number, number];
  const start = s.every === 12 && s.month ? s.month : m;
  const i = start - 1 + k * s.every;
  const yy = y + Math.floor(i / 12), mm = (i % 12) + 1;
  return ymd(yy, mm, Math.min(Math.max(s.day, 1), daysIn(yy, mm)));
}

/** The next date the link goes: on or after the day it was set, and after the last send. */
export function nextLinkDate(s: LinkSchedule): string {
  for (let k = 0; ; k++) {
    const d = dateAt(s, k);
    if (d >= s.from && (!s.lastSent || d > s.lastSent)) return d;
  }
}

/** Today's IST date and hour. */
export function istNow(now: Date): { date: string; hour: number } {
  const t = new Date(now.getTime() + 330 * 60_000);
  return { date: t.toISOString().slice(0, 10), hour: t.getUTCHours() };
}

/** Due when its date has come (a missed day is sent once, late) and it is past 9 AM IST. */
export function linkDue(s: LinkSchedule, now: Date): boolean {
  const { date, hour } = istNow(now);
  const next = nextLinkDate(s);
  return next < date || (next === date && hour >= LINK_SEND_HOUR_IST);
}
