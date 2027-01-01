import { periodOf } from '@ledgerlens/core';
import { and, bankStatements, captures, eq, or, sql, usageCounters, type Tx } from '@ledgerlens/db';
import { enqueue } from './queues';

export const currentPeriod = () => periodOf(new Date(), 'Asia/Kolkata');

/** What was read: a capture, a document (or the file it was split from), or neither (a file picked on a page of the app). */
export interface ReadFrom { captureId?: string | null; documentId?: string | null }

/** Where the file came from, for the cost: Kanakku, this app's WhatsApp, or added in the app. */
async function cameFrom(tx: Tx, f: ReadFrom): Promise<'kanakku' | 'whatsapp' | 'app'> {
  if (!f.captureId && !f.documentId) return 'app';
  const [r] = (await tx.execute(sql`select coalesce(
    (select wa_message_id from captures where id = ${f.captureId ?? null}::uuid),
    (select c.wa_message_id from client_documents d left join client_documents p on p.id = d.parent_id join captures c on c.id = coalesce(d.capture_id, p.capture_id) where d.id = ${f.documentId ?? null}::uuid)) as m`)) as unknown as { m: string | null }[];
  if (!r?.m || /^(UPLOAD|MSG)-/.test(r.m)) return 'app';
  return r.m.startsWith('KANAKKU-') ? 'kanakku' : 'whatsapp';
}

export async function bumpUsage(
  tx: Tx,
  firmId: string,
  d: { captures?: number; haiku?: number; sonnet?: number; costMicroUsd?: number },
  from: ReadFrom = {},
  period = currentPeriod(),
) {
  const cost = d.costMicroUsd ?? 0;
  const via = cost ? await cameFrom(tx, from) : 'app';
  const split = { costKanakkuMicroUsd: via === 'kanakku' ? cost : 0, costWhatsappMicroUsd: via === 'whatsapp' ? cost : 0, costAppMicroUsd: via === 'app' ? cost : 0 };
  await tx
    .insert(usageCounters)
    .values({ firmId, period, capturesProcessed: d.captures ?? 0, aiCallsHaiku: d.haiku ?? 0, aiCallsSonnet: d.sonnet ?? 0, aiCostMicroUsd: cost, ...split })
    .onConflictDoUpdate({
      target: [usageCounters.firmId, usageCounters.period],
      set: {
        capturesProcessed: sql`${usageCounters.capturesProcessed} + ${d.captures ?? 0}`,
        aiCallsHaiku: sql`${usageCounters.aiCallsHaiku} + ${d.haiku ?? 0}`,
        aiCallsSonnet: sql`${usageCounters.aiCallsSonnet} + ${d.sonnet ?? 0}`,
        aiCostMicroUsd: sql`${usageCounters.aiCostMicroUsd} + ${cost}`,
        costKanakkuMicroUsd: sql`${usageCounters.costKanakkuMicroUsd} + ${split.costKanakkuMicroUsd}`,
        costWhatsappMicroUsd: sql`${usageCounters.costWhatsappMicroUsd} + ${split.costWhatsappMicroUsd}`,
        costAppMicroUsd: sql`${usageCounters.costAppMicroUsd} + ${split.costAppMicroUsd}`,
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
