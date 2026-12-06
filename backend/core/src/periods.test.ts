import { describe, expect, it } from 'vitest';
import { presetRange, rangeLabel, resolveRange, rangeInstants } from './periods';

const NOW = new Date('2026-12-02T06:00:00Z'); // Wed 2 Dec 2026, IST

describe('period presets (§7.1)', () => {
  it.each([
    ['this_week', '2026-11-30', '2026-12-06'],
    ['last_week', '2026-11-23', '2026-11-29'],
    ['this_month', '2026-12-01', '2026-12-31'],
    ['last_month', '2026-11-01', '2026-11-30'],
    ['this_quarter', '2026-10-01', '2026-12-31'],
    ['this_fy', '2026-04-01', '2027-03-31'],
    ['last_fy', '2025-04-01', '2026-03-31'],
  ] as const)('%s → %s … %s', (p, from, to) => expect(presetRange(p, NOW)).toEqual({ from, to }));

  it('FY in Jan–Mar belongs to the previous April', () => expect(presetRange('this_fy', new Date('2027-02-10T06:00:00Z'))).toEqual({ from: '2026-04-01', to: '2027-03-31' }));
  it('late evening UTC is already the next IST day', () => expect(presetRange('this_month', new Date('2026-11-30T20:00:00Z')).from).toBe('2026-12-01'));

  it('labels', () => {
    expect(rangeLabel('2026-11-01', '2026-11-30')).toBe('Nov 2026');
    expect(rangeLabel('2026-10-01', '2026-11-30')).toBe('Oct – Nov 2026');
    expect(rangeLabel('2026-04-01', '2027-03-31')).toBe('FY 2026-27');
    expect(rangeLabel('2026-11-01', '2026-11-15')).toBe('1–15 Nov 2026');
    expect(rangeLabel('2026-10-28', '2026-11-03')).toBe('28 Oct – 3 Nov 2026');
  });

  it('resolveRange: from/to, legacy period=YYYY-MM, preset, default', () => {
    expect(resolveRange({ from: '2026-11-01', to: '2026-11-30' }, NOW)).toMatchObject({ preset: 'last_month', label: 'Nov 2026' });
    expect(resolveRange({ period: '2026-10' }, NOW)).toMatchObject({ from: '2026-10-01', to: '2026-10-31', preset: 'custom' });
    expect(resolveRange({ preset: 'this_fy' }, NOW)).toMatchObject({ from: '2026-04-01', to: '2027-03-31' });
    expect(resolveRange({ from: '2026-12-31', to: '2026-01-01' }, NOW)).toMatchObject({ preset: 'this_month' });
    expect(resolveRange({}, NOW).preset).toBe('this_month');
  });

  it('instants are IST midnight to next IST midnight', () => {
    const r = rangeInstants('2026-11-01', '2026-11-30');
    expect(r.start.toISOString()).toBe('2026-10-31T18:30:00.000Z');
    expect(r.end.toISOString()).toBe('2026-11-30T18:30:00.000Z');
  });
});
