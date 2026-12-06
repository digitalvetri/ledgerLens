import { DEFAULT_TZ, localDayNumber } from './dates';
import { formatInr } from './money';

/**
 * §7.2 tally report builder (pure). Bank lines are the truth; book entries are the proofs.
 * One entry = one payment: an entry's multiple proofs (bill + screenshot) never multiply anything.
 */

export interface TallyAccount {
  id: string;
  kind: 'bank' | 'cash';
  bankName: string | null;
  accountMasked: string | null;
  nickname?: string | null;
}
export interface TallyLine {
  id: string;
  accountId: string;
  postedAt: Date;
  narration: string;
  refNo: string | null;
  debitPaise: number;
  creditPaise: number;
  matchState: 'unmatched' | 'matched' | 'ignored';
  transactionId: string | null;
  ignoreReason: string | null;
}
export interface TallyProof {
  kind: 'screenshot' | 'bill' | 'text';
  shortId: string | null;
  captureId: string;
}
export interface TallyEntry {
  id: string;
  shortId: string;
  txnAt: Date | null;
  amountPaise: number;
  direction: 'inflow' | 'outflow' | 'unknown';
  partyName: string | null;
  narration: string | null;
  utr: string | null;
  accountId: string | null;
  isCash: boolean;
  reviewState: string;
  reconState: 'unreconciled' | 'matched' | 'unmatched' | 'manually_matched';
  bankLineId: string | null;
  payMode: string | null;
  proofs: TallyProof[];
}
export interface TallyInput {
  period: { from: string; to: string };
  /** Chosen accounts; empty = all bank accounts. */
  accountIds: string[];
  accounts: TallyAccount[];
  /** Usually pre-filtered by the caller; re-filtered here defensively. */
  lines: TallyLine[];
  entries: TallyEntry[];
  tz?: string;
  generatedAt?: Date;
}
export interface TallyAccountCoverage {
  accountId: string;
  byCount: number;
  byValue: number;
  missingCount: number;
  missingValue: number;
  lineCount: number;
  matchedCount: number;
}
export interface TallyWeekCoverage {
  weekStart: string;
  byCount: number;
  byValue: number;
  lines: number;
  matched: number;
}
export interface TallyReport {
  period: { from: string; to: string };
  accounts: TallyAccount[];
  totals: { bankDebits: number; bankCredits: number; bookOut: number; bookIn: number };
  buckets: {
    matched: { line: TallyLine; entry: TallyEntry }[];
    missingProof: TallyLine[];
    proofNotInBank: TallyEntry[];
    ignored: TallyLine[];
    cashEntries: TallyEntry[];
  };
  coverage: {
    /** 1 when there are no bank lines; check `lines` before showing it as a percentage. */
    byCount: number;
    byValue: number;
    /** Bank lines the coverage is based on (ignored lines excluded). 0 = nothing to compare in this period. */
    lines: number;
    perAccount: TallyAccountCoverage[];
    perWeek: TallyWeekCoverage[];
  };
  generatedAt: string;
}

const DAY_MS = 86_400_000;
const EXCLUDED_REVIEW = new Set(['rejected', 'duplicate']);
const MATCHED_RECON = new Set(['matched', 'manually_matched']);

const ymdOfDayNumber = (n: number) => new Date(n * DAY_MS).toISOString().slice(0, 10);
/** Day 0 (1970-01-01) is a Thursday → Monday of that week is n - ((n + 3) mod 7). */
const mondayOf = (n: number) => n - (((n + 3) % 7) + 7) % 7;
const lineValue = (l: TallyLine) => l.debitPaise + l.creditPaise;
const ratio = (num: number, den: number) => (den === 0 ? 1 : num / den);

const byLineDate = (a: TallyLine, b: TallyLine) =>
  a.postedAt.getTime() - b.postedAt.getTime() || a.id.localeCompare(b.id);
const byEntryDate = (a: TallyEntry, b: TallyEntry) =>
  (a.txnAt?.getTime() ?? 0) - (b.txnAt?.getTime() ?? 0) || a.id.localeCompare(b.id);

export function buildTallyReport(input: TallyInput): TallyReport {
  const tz = input.tz ?? DEFAULT_TZ;
  const { from, to } = input.period;
  const inPeriod = (d: Date) => {
    const ymd = ymdOfDayNumber(localDayNumber(d, tz));
    return ymd >= from && ymd <= to;
  };

  const banks = input.accounts.filter((a) => a.kind === 'bank');
  const chosenAccounts = input.accountIds.length
    ? banks.filter((a) => input.accountIds.includes(a.id))
    : banks;
  const chosen = new Set(chosenAccounts.map((a) => a.id));

  // Bank side (deduped by id defensively).
  const seenLine = new Set<string>();
  const lines = input.lines.filter((l) => {
    if (seenLine.has(l.id) || !chosen.has(l.accountId) || !inPeriod(l.postedAt)) return false;
    seenLine.add(l.id);
    return true;
  });

  // Book side.
  const live = input.entries.filter((e) => !EXCLUDED_REVIEW.has(e.reviewState));
  const entryById = new Map(live.map((e) => [e.id, e]));
  const claimedBy = new Map<string, TallyEntry>(); // line id → entry that says it matched it
  for (const e of live) if (e.bankLineId && MATCHED_RECON.has(e.reconState)) claimedBy.set(e.bankLineId, e);
  const considered = live.filter(
    (e) =>
      e.txnAt !== null &&
      inPeriod(e.txnAt) &&
      (e.isCash || e.accountId === null || chosen.has(e.accountId)),
  );

  const matched: { line: TallyLine; entry: TallyEntry }[] = [];
  const missingProof: TallyLine[] = [];
  const ignored: TallyLine[] = [];
  const usedEntries = new Set<string>();
  for (const l of lines) {
    if (l.matchState === 'ignored') {
      ignored.push(l);
      continue;
    }
    let entry: TallyEntry | undefined;
    if (l.matchState === 'matched' && l.transactionId) entry = entryById.get(l.transactionId);
    entry ??= claimedBy.get(l.id);
    if (entry && !entry.isCash && !usedEntries.has(entry.id)) {
      usedEntries.add(entry.id);
      matched.push({ line: l, entry });
    } else {
      missingProof.push(l);
    }
  }

  const cashEntries = considered.filter((e) => e.isCash);
  const proofNotInBank = considered.filter(
    (e) =>
      !e.isCash &&
      !usedEntries.has(e.id) &&
      // Matched to a bank line outside this report (other bank / adjacent period) → it is in the bank.
      !(e.bankLineId && MATCHED_RECON.has(e.reconState) && !seenLine.has(e.bankLineId)),
  );

  const counted = lines.filter((l) => l.matchState !== 'ignored');
  const matchedIds = new Set(matched.map((m) => m.line.id));
  const totals = { bankDebits: 0, bankCredits: 0, bookOut: 0, bookIn: 0 };
  for (const l of counted) {
    totals.bankDebits += l.debitPaise;
    totals.bankCredits += l.creditPaise;
  }
  for (const e of considered) {
    if (e.direction === 'outflow') totals.bookOut += e.amountPaise;
    else if (e.direction === 'inflow') totals.bookIn += e.amountPaise;
  }

  const agg = (ls: TallyLine[]) => {
    let value = 0, mCount = 0, mValue = 0;
    for (const l of ls) {
      value += lineValue(l);
      if (matchedIds.has(l.id)) {
        mCount += 1;
        mValue += lineValue(l);
      }
    }
    return { count: ls.length, value, mCount, mValue };
  };

  const all = agg(counted);
  const perAccount = chosenAccounts.map((a) => {
    const s = agg(counted.filter((l) => l.accountId === a.id));
    return {
      accountId: a.id,
      byCount: ratio(s.mCount, s.count),
      byValue: ratio(s.mValue, s.value),
      missingCount: s.count - s.mCount,
      missingValue: s.value - s.mValue,
      lineCount: s.count,
      matchedCount: s.mCount,
    };
  });

  const weeks = new Map<number, TallyLine[]>();
  for (const l of counted) {
    const w = mondayOf(localDayNumber(l.postedAt, tz));
    weeks.set(w, [...(weeks.get(w) ?? []), l]);
  }
  const perWeek = [...weeks.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([w, ls]) => {
      const s = agg(ls);
      return {
        weekStart: ymdOfDayNumber(w),
        byCount: ratio(s.mCount, s.count),
        byValue: ratio(s.mValue, s.value),
        lines: s.count,
        matched: s.mCount,
      };
    });

  return {
    period: { from, to },
    accounts: chosenAccounts,
    totals,
    buckets: {
      matched: matched.sort((a, b) => byLineDate(a.line, b.line)),
      missingProof: missingProof.sort(byLineDate),
      proofNotInBank: proofNotInBank.sort(byEntryDate),
      ignored: ignored.sort(byLineDate),
      cashEntries: cashEntries.sort(byEntryDate),
    },
    coverage: {
      byCount: ratio(all.mCount, all.count),
      byValue: ratio(all.mValue, all.value),
      lines: all.count,
      perAccount,
      perWeek,
    },
    generatedAt: (input.generatedAt ?? new Date()).toISOString(),
  };
}

/** "₹23,450.00" → "₹23,450"; keeps real paise ("₹10.50"). */
const rupees = (paise: number) => formatInr(paise).replace(/\.00$/, '');

/** Whole percent, floored so that anything short of full coverage never reads "100%". */
const pct = (x: number) => Math.floor(x * 100 + 1e-9);

/**
 * One-line summary for WhatsApp / share text, e.g.
 * "Bookkeeping report — Nov 2026 (SBI, HDFC): 92% covered. 8 bank transactions (₹23,450) have no proof. View: https://…"
 */
export function tallySummaryText(
  r: TallyReport,
  opts: { periodLabel: string; bankLabels: string; link?: string },
): string {
  const head = `Bookkeeping report — ${opts.periodLabel}${opts.bankLabels ? ` (${opts.bankLabels})` : ''}`;
  const n = r.buckets.missingProof.length;
  const value = r.buckets.missingProof.reduce((s, l) => s + lineValue(l), 0);
  const missing =
    n === 0
      ? 'All bank transactions have proof.'
      : `${n} bank transaction${n === 1 ? '' : 's'} (${rupees(value)}) ${n === 1 ? 'has' : 'have'} no proof.`;
  const link = opts.link ? ` View: ${opts.link}` : '';
  if (r.coverage.lines === 0) return `${head}: no bank transactions to check in this period.${link}`;
  return `${head}: ${pct(r.coverage.byCount)}% covered. ${missing}${link}`;
}
