import 'server-only';
import { and, captures, count, eq, usageCounters, type Tx } from '@ledgerlens/db';
import { periodOf } from '@ledgerlens/core/dates';

/** This month's AI usage (billed to the firm's own Anthropic account) and captures waiting for a key. */
export async function usageFor(tx: Tx, firmId: string, period = periodOf(new Date(), 'Asia/Kolkata')) {
  const [u] = await tx.select().from(usageCounters).where(and(eq(usageCounters.firmId, firmId), eq(usageCounters.period, period)));
  const [h] = await tx.select({ n: count() }).from(captures).where(and(eq(captures.firmId, firmId), eq(captures.status, 'awaiting_key')));
  return {
    period,
    captures: u?.capturesProcessed ?? 0,
    haiku: u?.aiCallsHaiku ?? 0,
    sonnet: u?.aiCallsSonnet ?? 0,
    costUsd: (u?.aiCostMicroUsd ?? 0) / 1e6,
    awaitingKey: h?.n ?? 0,
  };
}
