import { createHash } from 'node:crypto';
import { DEFAULT_TZ } from './dates';
import type { StatementLine } from './statement';

export interface BalanceCheck {
  ok: boolean;
  /** 1-based index into `lines` of the first row whose balance does not follow from the previous one. */
  badRow: number | null;
  opening: number | null;
  closing: number | null;
}

const TOLERANCE_PAISE = 1;

/**
 * Running-balance validation: each row's balance = previous balance − debit + credit (±1 paise).
 * Rows without a balance are not checked but still move the running balance forward. The opening balance is
 * derived from the first row with a balance when not given. Closing = last balance shown.
 */
export function checkRunningBalance(lines: StatementLine[], opening?: number | null): BalanceCheck {
  let running: number | null = opening ?? null;
  let derivedOpening: number | null = opening ?? null;
  if (derivedOpening == null) {
    // opening = first shown balance, unwound through every row up to and including it
    const firstIdx = lines.findIndex((l) => l.balancePaise != null);
    if (firstIdx >= 0) {
      let b = lines[firstIdx]!.balancePaise!;
      for (let i = firstIdx; i >= 0; i--) b = b + lines[i]!.debitPaise - lines[i]!.creditPaise;
      derivedOpening = b;
      running = b;
    }
  }
  let closing: number | null = null;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    const expected = running == null ? null : running - l.debitPaise + l.creditPaise;
    if (l.balancePaise == null) {
      running = expected;
      continue;
    }
    if (expected != null && Math.abs(expected - l.balancePaise) > TOLERANCE_PAISE) {
      return { ok: false, badRow: i + 1, opening: derivedOpening, closing: lastBalance(lines) };
    }
    running = l.balancePaise;
    closing = l.balancePaise;
  }
  return { ok: true, badRow: null, opening: derivedOpening, closing };
}

function lastBalance(lines: StatementLine[]): number | null {
  for (let i = lines.length - 1; i >= 0; i--) if (lines[i]!.balancePaise != null) return lines[i]!.balancePaise;
  return null;
}

const istDay = new Intl.DateTimeFormat('en-CA', { timeZone: DEFAULT_TZ, year: 'numeric', month: '2-digit', day: '2-digit' });

export function normalizeNarration(s: string): string {
  return s.normalize('NFKC').toLowerCase().replace(/[^a-z0-9\s]+/g, '').replace(/\s+/g, ' ').trim();
}

/**
 * Dedup key for a bank line (`bank_lines.line_hash`). Overlapping statements of the same account produce the same
 * hash. `ordinal` (position among identical lines) only participates when there is no balance to tell them apart.
 */
export function lineHash(p: {
  accountId: string;
  postedAt: Date;
  amountPaise: number;
  narration: string;
  balancePaise: number | null;
  ordinal?: number | null;
}): string {
  const parts = [
    p.accountId,
    istDay.format(p.postedAt),
    String(p.amountPaise),
    normalizeNarration(p.narration),
    p.balancePaise == null ? '' : String(p.balancePaise),
  ];
  if (p.balancePaise == null) parts.push(String(p.ordinal ?? 0));
  return createHash('sha256').update(parts.join('|')).digest('hex');
}

/**
 * Bank statements give a date but no time, so lines of one day have no natural order once stored. This puts them
 * back in bank order (oldest first): per account and day, each line follows the one whose balance it continues
 * (previous balance − debit + credit = this balance). Lines without a balance keep their relative order at the end
 * of their day. Pure; returns a new array.
 */
export function orderByRunningBalance<L extends { id: string; postedAt: Date; debitPaise: number; creditPaise: number; balancePaise: number | null; accountId?: string | null }>(lines: L[]): L[] {
  const dayKey = (l: L) => `${l.accountId ?? ''}|${istDay.format(l.postedAt)}`;
  const sorted = [...lines].sort((a, b) => a.postedAt.getTime() - b.postedAt.getTime());
  const groups = new Map<string, L[]>();
  for (const l of sorted) groups.set(dayKey(l), [...(groups.get(dayKey(l)) ?? []), l]);
  const ordered = new Map<string, L[]>();
  for (const [k, g] of groups) {
    const withBal = g.filter((l) => l.balancePaise != null);
    const rest = g.filter((l) => l.balancePaise == null);
    const prevOf = (l: L) => l.balancePaise! + l.debitPaise - l.creditPaise;
    const balances = new Set(withBal.map((l) => l.balancePaise));
    const out: L[] = [];
    const left = new Set(withBal);
    // start: a line whose previous balance is not produced by another line of the same day
    let cur = withBal.find((l) => !balances.has(prevOf(l))) ?? withBal[0];
    while (cur && left.has(cur)) {
      out.push(cur);
      left.delete(cur);
      const bal = cur.balancePaise;
      cur = [...left].find((l) => prevOf(l) === bal) ?? [...left][0];
    }
    ordered.set(k, [...out, ...rest]);
  }
  // keep days (and accounts within a day) in date order
  const seen = new Set<string>();
  const result: L[] = [];
  for (const l of sorted) {
    const k = dayKey(l);
    if (seen.has(k)) continue;
    seen.add(k);
    result.push(...ordered.get(k)!);
  }
  return result;
}
