import { lineHash } from './statement-balance';
import type { StatementLine } from './statement';
import { formatIstDate } from './dates';

/**
 * Adds the dedupe hash to parsed statement lines. When a line has no running balance, two genuine identical
 * lines on the same day would collide, so their position among identical lines that day is part of the hash.
 */
export function withLineHashes<L extends StatementLine>(lines: L[], accountId: string): (L & { lineHash: string })[] {
  const seen = new Map<string, number>();
  return lines.map((l) => {
    const amountPaise = l.creditPaise - l.debitPaise;
    let ordinal: number | null = null;
    if (l.balancePaise == null) {
      const k = `${formatIstDate(l.postedAt)}|${amountPaise}|${l.narration.trim().toLowerCase()}`;
      ordinal = seen.get(k) ?? 0;
      seen.set(k, ordinal + 1);
    }
    return { ...l, lineHash: lineHash({ accountId, postedAt: l.postedAt, amountPaise, narration: l.narration, balancePaise: l.balancePaise, ordinal }) };
  });
}

export { cashTransferKind, ignoreReasonFor } from './line-rules';

/** Own-account transfer: the narration mentions the last 4 digits of another account of the same client. */
export function ownTransferReason(narration: string, otherLast4: string[]): string | null {
  for (const l4 of otherLast4) if (new RegExp(`(?<!\\d)${l4}(?!\\d)`).test(narration) && /\b(self|own|trf|transfer|tfr|to a\/?c|by a\/?c)\b/i.test(narration)) return 'own_transfer';
  return null;
}
