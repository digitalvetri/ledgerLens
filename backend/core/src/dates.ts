/**
 * Date parsing for UPI screenshots and bank statements. The model returns strings exactly as shown;
 * all interpretation happens here. Wall-clock values are interpreted in the firm timezone (default IST).
 */

export const DEFAULT_TZ = 'Asia/Kolkata';
const DAY_MS = 86_400_000;

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6,
  jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11,
  november: 11, dec: 12, december: 12,
};
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const dtfCache = new Map<string, Intl.DateTimeFormat>();
function partsIn(tz: string, d: Date) {
  let f = dtfCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    dtfCache.set(tz, f);
  }
  const p: Record<string, number> = {};
  for (const x of f.formatToParts(d)) if (x.type !== 'literal') p[x.type] = Number(x.value);
  return { y: p.year!, m: p.month!, d: p.day!, h: p.hour! % 24, mi: p.minute!, s: p.second! };
}

/** Offset of `tz` from UTC at instant `d`, in minutes (IST → 330). */
export function tzOffsetMinutes(tz: string, d: Date): number {
  const p = partsIn(tz, d);
  const asUtc = Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s);
  return Math.round((asUtc - Math.floor(d.getTime() / 1000) * 1000) / 60_000);
}

/** Wall-clock time in `tz` → UTC instant. */
export function wallClockToDate(tz: string, y: number, mo: number, d: number, h = 0, mi = 0, s = 0): Date {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  const off1 = tzOffsetMinutes(tz, new Date(guess));
  const t = guess - off1 * 60_000;
  const off2 = tzOffsetMinutes(tz, new Date(t));
  return new Date(off1 === off2 ? t : guess - off2 * 60_000);
}

function validYmd(y: number, m: number, d: number) {
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1) return false;
  return d <= new Date(Date.UTC(y, m, 0)).getUTCDate();
}
const fullYear = (y: number) => (y < 100 ? 2000 + y : y);

/**
 * Parses date/time strings as displayed by GPay, PhonePe, Paytm, BHIM and bank apps, e.g.
 * "27 Oct 2026, 4:12 pm", "04:12 pm on 27 Oct 2026", "27/10/2026 16:12", "2026-10-27T16:12:05",
 * "Oct 27, 2026 4:12 PM", "Tue, 27 Oct 2026 16:12 IST", "16:12, 27 Oct" (year from `ref`), "27.10.2026".
 * Numeric dates are day-first (Indian convention). Date-only strings resolve to 00:00 local.
 */
export function parseUpiDate(input: string | null | undefined, tz = DEFAULT_TZ, ref?: Date): Date | null {
  if (!input) return null;
  // "28 / 11 / 2026": a date written by hand with gaps around the slashes.
  const raw = String(input).normalize('NFKC').trim().replace(/(\d)\s*([/.-])\s*(\d{1,2})\s*\2\s*(\d{2,4})(?!\d)/, '$1$2$3$2$4');
  if (!raw) return null;

  // ISO 8601 (with explicit offset → absolute instant; without → wall clock in tz)
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i.exec(raw);
  if (iso) {
    const [, y, mo, d, h = '0', mi = '0', s = '0', off] = iso;
    if (!validYmd(+y!, +mo!, +d!)) return null;
    if (off) {
      const t = new Date(raw.replace(' ', 'T'));
      return Number.isNaN(t.getTime()) ? null : t;
    }
    return wallClockToDate(tz, +y!, +mo!, +d!, +h, +mi, +s);
  }

  let s = ` ${raw.toLowerCase()} `
    .replace(/\b(ist|hrs?|hours)\b/g, ' ')
    .replace(/\b(mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)(day|nesday|rsday|urday)?\b,?/g, ' ')
    .replace(/[,|]/g, ' ')
    .replace(/\b(at|on|paid|received|sent|completed|successful|success|debited|credited|transaction|txn|date|time|of)\b/g, ' ');

  // time — first h:mm[:ss] [am|pm] that is not part of a dotted date like 27.10.2026, else "4 pm"
  let h = 0, mi = 0, sec = 0;
  let timeAt = -1, timeLen = 0, ap: string | undefined;
  for (const tm of s.matchAll(/(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?(?=\s|$)/g)) {
    const before = s.slice(0, tm.index);
    if (tm[0].includes('.') && !tm[0].includes(':') && (/[.\-/]\d{2,4}$/.test(tm[0]) || /\d[.]$/.test(before)))
      continue;
    const after = s.slice(tm.index + tm[0].length);
    if (/^[.\-/]\d{2,4}/.test(after)) continue;
    h = Number(tm[1]); mi = Number(tm[2]); sec = tm[3] ? Number(tm[3]) : 0; ap = tm[4];
    timeAt = tm.index; timeLen = tm[0].length;
    break;
  }
  if (timeAt < 0) {
    const ao = /\b(\d{1,2})\s*(a\.?m\.?|p\.?m\.?)(?=\s|$)/.exec(s);
    if (ao) { h = Number(ao[1]); ap = ao[2]; timeAt = ao.index; timeLen = ao[0].length; }
  }
  if (timeAt >= 0) {
    const a = ap?.replace(/\./g, '');
    if (a) {
      if (h < 1 || h > 12) return null;
      if (a === 'pm' && h !== 12) h += 12;
      if (a === 'am' && h === 12) h = 0;
    }
    if (h > 23 || mi > 59 || sec > 59) return null;
    s = s.slice(0, timeAt) + ' ' + s.slice(timeAt + timeLen);
  }
  s = s.replace(/\s+/g, ' ').trim();

  let y: number | undefined, mo: number | undefined, d: number | undefined;
  let m: RegExpExecArray | null;
  if ((m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(s))) {
    d = +m[1]!; mo = +m[2]!; y = fullYear(+m[3]!);
  } else if ((m = /^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})$/.exec(s))) {
    y = +m[1]!; mo = +m[2]!; d = +m[3]!;
  } else if ((m = /^(\d{1,2})(?:st|nd|rd|th)?[\s-]([a-z]+)\.?[\s-]?(\d{2}|\d{4})?$/.exec(s))) {
    d = +m[1]!; mo = MONTHS[m[2]!]; y = m[3] ? fullYear(+m[3]) : undefined;
  } else if ((m = /^([a-z]+)\.?\s(\d{1,2})(?:st|nd|rd|th)?\s?(\d{4}|\d{2})?$/.exec(s))) {
    mo = MONTHS[m[1]!]; d = +m[2]!; y = m[3] ? fullYear(+m[3]) : undefined;
  } else {
    return null;
  }
  if (!mo || !d) return null;

  if (y === undefined) {
    const r = ref ?? new Date();
    const rp = partsIn(tz, r);
    y = rp.y;
    // A year-less date later than the reference (+1 day) must be from last year.
    if (validYmd(y, mo, d) && wallClockToDate(tz, y, mo, d).getTime() > r.getTime() + DAY_MS) y -= 1;
  }
  if (!validYmd(y, mo, d)) return null;
  return wallClockToDate(tz, y, mo, d, h, mi, sec);
}

export function formatIstDate(d: Date, tz = DEFAULT_TZ): string {
  const p = partsIn(tz, d);
  return `${String(p.d).padStart(2, '0')} ${MONTH_SHORT[p.m - 1]} ${p.y}`;
}
export function formatIstTime(d: Date, tz = DEFAULT_TZ): string {
  const p = partsIn(tz, d);
  return `${String(p.h).padStart(2, '0')}:${String(p.mi).padStart(2, '0')}`;
}
export function formatIstDateTime(d: Date, tz = DEFAULT_TZ): string {
  return `${formatIstDate(d, tz)}, ${formatIstTime(d, tz)}`;
}

/** Calendar day number in `tz` (for "same day ± n" comparisons). */
export function localDayNumber(d: Date, tz = DEFAULT_TZ): number {
  const p = partsIn(tz, d);
  return Math.floor(Date.UTC(p.y, p.m - 1, p.d) / DAY_MS);
}

/** 'YYYY-MM' of the instant in tz. */
export function periodOf(d: Date, tz = DEFAULT_TZ): string {
  const p = partsIn(tz, d);
  return `${p.y}-${String(p.m).padStart(2, '0')}`;
}

/** 'YYYY-MM' → [start, end) instants in tz. */
export function periodRange(period: string, tz = DEFAULT_TZ): { start: Date; end: Date } {
  const m = /^(\d{4})-(\d{2})$/.exec(period);
  if (!m) throw new Error(`invalid period: ${period}`);
  const y = +m[1]!, mo = +m[2]!;
  if (mo < 1 || mo > 12) throw new Error(`invalid period: ${period}`);
  return {
    start: wallClockToDate(tz, y, mo, 1),
    end: mo === 12 ? wallClockToDate(tz, y + 1, 1, 1) : wallClockToDate(tz, y, mo + 1, 1),
  };
}

export const STATEMENT_DATE_FORMATS = [
  'DD/MM/YYYY', 'DD-MM-YYYY', 'DD-MMM-YYYY', 'DD MMM YYYY', 'YYYY-MM-DD', 'DD/MM/YY', 'MM/DD/YYYY',
] as const;
export type StatementDateFormat = (typeof STATEMENT_DATE_FORMATS)[number];

/** Bank statement date cell → 00:00 local in tz. Trailing time portions are ignored. */
export function parseStatementDate(input: string, format: string, tz = DEFAULT_TZ): Date | null {
  const s = String(input ?? '').trim().split(/\s+(?=\d{1,2}:\d{2})/)[0]!.trim();
  let m: RegExpExecArray | null;
  let y: number, mo: number | undefined, d: number;
  switch (format) {
    case 'DD/MM/YYYY':
    case 'DD-MM-YYYY': {
      const sep = format[2] === '/' ? '/' : '-';
      m = new RegExp(`^(\\d{1,2})\\${sep}(\\d{1,2})\\${sep}(\\d{4})$`).exec(s);
      if (!m) return null;
      d = +m[1]!; mo = +m[2]!; y = +m[3]!;
      break;
    }
    case 'DD/MM/YY':
      m = /^(\d{1,2})\/(\d{1,2})\/(\d{2})$/.exec(s);
      if (!m) return null;
      d = +m[1]!; mo = +m[2]!; y = 2000 + +m[3]!;
      break;
    case 'MM/DD/YYYY':
      m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
      if (!m) return null;
      mo = +m[1]!; d = +m[2]!; y = +m[3]!;
      break;
    case 'DD-MMM-YYYY':
    case 'DD MMM YYYY':
      m = (format === 'DD-MMM-YYYY' ? /^(\d{1,2})-([a-z]{3,9})-(\d{2}|\d{4})$/i : /^(\d{1,2}) ([a-z]{3,9}) (\d{2}|\d{4})$/i).exec(s);
      if (!m) return null;
      d = +m[1]!; mo = MONTHS[m[2]!.toLowerCase()]; y = fullYear(+m[3]!);
      break;
    case 'YYYY-MM-DD':
      m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
      if (!m) return null;
      y = +m[1]!; mo = +m[2]!; d = +m[3]!;
      break;
    default:
      return null;
  }
  if (!mo || !validYmd(y, mo, d)) return null;
  return wallClockToDate(tz, y, mo, d);
}

/** Picks the first format (Indian day-first preferred) that parses every non-empty sample. */
export function detectDateFormat(samples: string[]): string | null {
  const vals = samples.map((v) => String(v ?? '').trim()).filter(Boolean);
  if (!vals.length) return null;
  for (const f of STATEMENT_DATE_FORMATS) if (vals.every((v) => parseStatementDate(v, f) !== null)) return f;
  return null;
}
