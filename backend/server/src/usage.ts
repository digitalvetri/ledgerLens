import { periodOf } from '@ledgerlens/core';
import { and, bankStatements, captures, eq, or, sql, usageCounters, type Tx } from '@ledgerlens/db';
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

/**
 * Saving an AI key releases captures that arrived without one back into the extract queue, along with captures
 * that failed only because the previous key was rejected (invalid key / no credit). Nothing is dropped.
 */
export async function releaseAwaitingKey(tx: Tx, firmId: string): Promise<number> {
  const held = await tx
    .update(captures)
    .set({ status: 'queued', error: null })
    .where(
      and(
        eq(captures.firmId, firmId),
        or(
          eq(captures.status, 'awaiting_key'),
          and(eq(captures.status, 'failed'), sql`${captures.error} ~* '(authentication_error|invalid x-api-key|credit balance)'`),
        ),
      ),
    )
    .returning({ id: captures.id });
  for (const h of held) await enqueue('extract', { firmId, captureId: h.id }, { jobId: `extract-${h.id}-r${Date.now()}` });
  // Statements that need AI (scanned PDFs, photos) were held too — screenshots, bills and statements all resume.
  const stmts = await tx
    .update(bankStatements)
    .set({ parseStatus: 'queued', parseError: null })
    .where(and(eq(bankStatements.firmId, firmId), or(
      eq(bankStatements.parseStatus, 'awaiting_key'),
      and(eq(bankStatements.parseStatus, 'failed'), sql`${bankStatements.parseError} ~* '(authentication_error|invalid x-api-key|credit balance)'`),
    )))
    .returning({ id: bankStatements.id });
  for (const s of stmts) await enqueue('statement-intake', { firmId, statementId: s.id }, { jobId: `stmt-${s.id}-r${Date.now()}` });
  return held.length + stmts.length;
}
