import { describe, expect, it } from 'vitest';
import { linkDue, nextLinkDate } from './link-schedule';

const at = (ist: string) => new Date(`${ist}+05:30`);

describe('report link schedule', () => {
  it('monthly on the 5th, set on the 17th: first send next month', () => {
    expect(nextLinkDate({ every: 1, day: 5, from: '2026-12-17', lastSent: null })).toBe('2027-01-05');
  });
  it('set on the day itself: goes today, after 9 AM only', () => {
    const s = { every: 1 as const, day: 17, from: '2026-12-17', lastSent: null };
    expect(linkDue(s, at('2026-12-17T08:30:00'))).toBe(false);
    expect(linkDue(s, at('2026-12-17T09:05:00'))).toBe(true);
  });
  it('every 3 months from the month it was set', () => {
    const s = { every: 3 as const, day: 10, from: '2026-12-01', lastSent: '2026-12-10' };
    expect(nextLinkDate(s)).toBe('2027-03-10');
    expect(linkDue(s, at('2027-02-10T10:00:00'))).toBe(false);
    expect(linkDue(s, at('2027-03-10T10:00:00'))).toBe(true);
  });
  it('day 31 goes on the last day of short months', () => {
    expect(nextLinkDate({ every: 1, day: 31, from: '2027-02-01', lastSent: null })).toBe('2027-02-28');
    expect(nextLinkDate({ every: 1, day: 31, from: '2027-02-01', lastSent: '2027-02-28' })).toBe('2027-03-31');
  });
  it('every week on Monday (17-12-2026 is a Thursday)', () => {
    expect(nextLinkDate({ every: 0, day: 1, from: '2026-12-17', lastSent: null })).toBe('2026-12-21');
    expect(nextLinkDate({ every: 0, day: 1, from: '2026-12-17', lastSent: '2026-12-21' })).toBe('2026-12-28');
    expect(nextLinkDate({ every: 0, day: 4, from: '2026-12-17', lastSent: null })).toBe('2026-12-17');
  });
  it('every 2 months', () => {
    expect(nextLinkDate({ every: 2, day: 1, from: '2026-12-17', lastSent: null })).toBe('2027-02-01');
    expect(nextLinkDate({ every: 2, day: 1, from: '2026-12-17', lastSent: '2027-02-01' })).toBe('2027-04-01');
  });
  it('every year on 1 April', () => {
    expect(nextLinkDate({ every: 12, day: 1, month: 4, from: '2026-12-17', lastSent: null })).toBe('2027-04-01');
    expect(nextLinkDate({ every: 12, day: 1, month: 4, from: '2026-12-17', lastSent: '2027-04-01' })).toBe('2028-04-01');
    expect(nextLinkDate({ every: 12, day: 29, month: 2, from: '2027-01-01', lastSent: null })).toBe('2027-02-28');
  });
  it('a missed day is sent once, late; not again until the next date', () => {
    expect(linkDue({ every: 1, day: 5, from: '2026-12-01', lastSent: null }, at('2026-12-07T03:00:00'))).toBe(true);
    expect(linkDue({ every: 1, day: 5, from: '2026-12-01', lastSent: '2026-12-07' }, at('2026-12-20T12:00:00'))).toBe(false);
  });
});
