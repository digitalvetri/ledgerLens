import { periodOf } from '@ledgerlens/core';
import { and, captures, eq, sql, usageCounters, type Tx } from '@ledgerlens/db';
import { enqueue } from './queues';

export const currentPeriod = () => periodOf(new Date(), 'Asia/Kolkata');

export async function bumpUsage(
  tx: Tx,
  firmId: string,
  d: { captures?: number; haiku?: number; sonnet?: number; costMicroUsd?: number },
  period = currentPeriod(),
) {
  await tx
    .insert(usageCounters)
    .values({ firmId, period, capturesProcessed: d.captures ?? 0, aiCallsHaiku: d.haiku ?? 0, aiCallsSonnet: d.sonnet ?? 0, aiCostMicroUsd: d.costMicroUsd ?? 0 })
    .onConflictDoUpdate({
      target: [usageCounters.firmId, usageCounters.period],
      set: {
        capturesProcessed: sql`${usageCounters.capturesProcessed} + ${d.captures ?? 0}`,
        aiCallsHaiku: sql`${usageCounters.aiCallsHaiku} + ${d.haiku ?? 0}`,
        aiCallsSonnet: sql`${usageCounters.aiCallsSonnet} + ${d.sonnet ?? 0}`,
        aiCostMicroUsd: sql`${usageCounters.aiCostMicroUsd} + ${d.costMicroUsd ?? 0}`,
      },
    });
}

/** Saving an AI key releases captures that arrived without one back into the extract queue. Nothing is dropped. */
export async function releaseAwaitingKey(tx: Tx, firmId: string): Promise<number> {
  const held = await tx
    .update(captures)
    .set({ status: 'queued' })
    .where(and(eq(captures.firmId, firmId), eq(captures.status, 'awaiting_key')))
    .returning({ id: captures.id });
  for (const h of held) await enqueue('extract', { firmId, captureId: h.id }, { jobId: `extract-${h.id}-r${Date.now()}` });
  return held.length;
}
