import 'server-only';
import { and, captures, desc, eq, gte, inArray, isNull, lt, ne, sql, transactions, type Tx } from '@ledgerlens/db';

/**
 * Pictures and files sent as proof that never became an entry (no AI key yet, reading failed, or the reader thought
 * it was not a payment). The tally only compares entries, so without this list such proof would be silently skipped.
 */
export const UNCHECKED_STATUSES = ['received', 'queued', 'processing', 'awaiting_key', 'failed', 'not_payment'] as const;
export type UncheckedProof = { id: string; at: string; status: (typeof UNCHECKED_STATUSES)[number]; sender: string | null; caption: string | null; isPdf: boolean; docName: string | null; hasImage: boolean };

export async function loadUncheckedProofs(tx: Tx, firmId: string, clientId: string, start: Date, end: Date): Promise<UncheckedProof[]> {
  const rows = await tx
    .select({
      id: captures.id,
      at: captures.messageTs,
      status: captures.status,
      senderName: captures.senderName,
      senderPhone: captures.senderPhone,
      caption: captures.caption,
      mime: captures.mime,
      docName: captures.documentName,
      imageKey: captures.imageKey,
      originalKey: captures.originalKey,
      deleted: captures.imageDeletedAt,
    })
    .from(captures)
    .leftJoin(transactions, eq(transactions.captureId, captures.id))
    .where(
      and(
        eq(captures.firmId, firmId),
        eq(captures.clientId, clientId),
        ne(captures.kind, 'text'),
        inArray(captures.status, [...UNCHECKED_STATUSES]),
        isNull(transactions.id),
        // Filed under Documents: entered or matched from there, not a skipped proof.
        sql`not exists (select 1 from client_documents d where d.capture_id = "captures"."id" and d.doc_type is distinct from 'other')`,
        gte(captures.messageTs, start),
        lt(captures.messageTs, end),
      ),
    )
    .orderBy(desc(captures.messageTs))
    .limit(200);
  return rows.map((r) => ({
    id: r.id,
    at: r.at.toISOString(),
    status: r.status as UncheckedProof['status'],
    sender: r.senderName ?? r.senderPhone ?? null,
    caption: r.caption,
    isPdf: r.mime === 'application/pdf',
    docName: r.docName,
    hasImage: !!(r.imageKey || r.originalKey) && !r.deleted,
  }));
}
