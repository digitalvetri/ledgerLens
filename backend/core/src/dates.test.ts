import { describe, expect, it } from 'vitest';
import {
  detectDateFormat, formatIstDate, formatIstDateTime, formatIstTime, parseStatementDate, parseUpiDate, periodOf,
  periodRange, tzOffsetMinutes,
} from './dates';

const ist = (iso: string) => new Date(`${iso}+05:30`).toISOString();
const ref = new Date('2026-10-28T06:00:00Z');

describe('parseUpiDate', () => {
  const cases: [string, string][] = [
    ['27 Oct 2026, 4:12 pm', '2026-10-27T16:12:00'],
    ['27 October 2026 at 04:12 PM', '2026-10-27T16:12:00'],
    ['04:12 pm on 27 Oct 2026', '2026-10-27T16:12:00'],
    ['27/10/2026 16:12', '2026-10-27T16:12:00'],
    ['27-10-2026 16:12:05', '2026-10-27T16:12:05'],
    ['2026-10-27T16:12:05', '2026-10-27T16:12:05'],
    ['2026-10-27 16:12', '2026-10-27T16:12:00'],
    ['Oct 27, 2026 4:12 PM', '2026-10-27T16:12:00'],
    ['27 Oct 26, 4:12 PM', '2026-10-27T16:12:00'],
    ['Tue, 27 Oct 2026 16:12', '2026-10-27T16:12:00'],
    ['Tuesday, 27 October 2026, 4:12 pm IST', '2026-10-27T16:12:00'],
    ['27 Oct 2026', '2026-10-27T00:00:00'],
    ['16:12, 27 Oct', '2026-10-27T16:12:00'],
    ['27.10.2026', '2026-10-27T00:00:00'],
    ['27.10.2026 16:12', '2026-10-27T16:12:00'],
    ['27/10/26 4:12 PM', '2026-10-27T16:12:00'],
    ['12:05 AM, 01 Nov 2026', '2026-11-01T00:05:00'],
    ['12:30 pm 27-Oct-2026', '2026-10-27T12:30:00'],
    ['27th Oct 2026 4:12pm', '2026-10-27T16:12:00'],
    ['4:12 p.m. 27 Oct 2026', '2026-10-27T16:12:00'],
    ['Paid on 27 Oct, 4:12 pm', '2026-10-27T16:12:00'],
    ['Not a date at all', ''],
  ];
  it.each(cases)('%s', (input, expected) => {
    const d = parseUpiDate(input, 'Asia/Kolkata', ref);
    if (!expected) expect(d).toBeNull();
    else expect(d?.toISOString()).toBe(ist(expected));
  });
  it('honours explicit offsets', () =>
    expect(parseUpiDate('2026-10-27T10:42:00Z')?.toISOString()).toBe('2026-10-27T10:42:00.000Z'));
  it('year-less date in the future is last year', () =>
    expect(parseUpiDate('31 Dec', 'Asia/Kolkata', ref)?.toISOString()).toBe(ist('2025-12-31T00:00:00')));
  it('rejects garbage and invalid dates', () => {
    for (const s of ['', 'hello', '31/02/2026', '27 Foo 2026', '25:00 27 Oct 2026', '13:00 pm 27 Oct 2026'])
      expect(parseUpiDate(s, 'Asia/Kolkata', ref)).toBeNull();
  });
});

describe('formatting & periods', () => {
  const d = new Date(ist('2026-10-28T10:44:00'));
  it('formats in IST', () => {
    expect(formatIstDate(d)).toBe('28 Oct 2026');
    expect(formatIstTime(d)).toBe('10:44');
    expect(formatIstDateTime(d)).toBe('28 Oct 2026, 10:44');
  });
  it('IST offset', () => expect(tzOffsetMinutes('Asia/Kolkata', d)).toBe(330));
  it('periodOf uses local month (UTC is still previous month)', () =>
    expect(periodOf(new Date(ist('2026-11-01T02:00:00')))).toBe('2026-11'));
  it('periodRange', () => {
    const r = periodRange('2026-12');
    expect(r.start.toISOString()).toBe(ist('2026-12-01T00:00:00'));
    expect(r.end.toISOString()).toBe(ist('2027-01-01T00:00:00'));
    expect(() => periodRange('2026-13')).toThrow();
  });
});

describe('statement dates', () => {
  const cases: [string, string, string][] = [
    ['27/10/2026', 'DD/MM/YYYY', '2026-10-27'],
    ['27-10-2026', 'DD-MM-YYYY', '2026-10-27'],
    ['27-Oct-2026', 'DD-MMM-YYYY', '2026-10-27'],
    ['27 Oct 2026', 'DD MMM YYYY', '2026-10-27'],
    ['2026-10-27', 'YYYY-MM-DD', '2026-10-27'],
    ['10/27/2026', 'MM/DD/YYYY', '2026-10-27'],
    ['27/10/26', 'DD/MM/YY', '2026-10-27'],
    ['27/10/2026 14:22:01', 'DD/MM/YYYY', '2026-10-27'],
  ];
  it.each(cases)('%s (%s)', (s, f, e) => expect(parseStatementDate(s, f)?.toISOString()).toBe(ist(`${e}T00:00:00`)));
  it('detects formats, preferring day-first', () => {
    expect(detectDateFormat(['01/02/2026', '27/10/2026'])).toBe('DD/MM/YYYY');
    expect(detectDateFormat(['27/10/26'])).toBe('DD/MM/YY');
    expect(detectDateFormat(['27 Oct 2026', '1 Nov 2026'])).toBe('DD MMM YYYY');
    expect(detectDateFormat(['10/27/2026', '10/28/2026'])).toBe('MM/DD/YYYY');
    expect(detectDateFormat(['garbage'])).toBeNull();
  });
});
