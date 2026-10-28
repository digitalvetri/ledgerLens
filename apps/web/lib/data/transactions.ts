import 'server-only';
import { describeFlag, FLAG_META } from '@ledgerlens/core';
import { auditLog, bankLines, captures, clientGroups, clients, desc, eq, transactionEdits, transactions, user, and, type Tx } from '@ledgerlens/db';

export const txnSelect = {
  t: transactions,
  c: {
    id: captures.id,
    senderName: captures.senderName,
    senderPhone: captures.senderPhone,
    messageTs: captures.messageTs,
    caption: captures.caption,
    imageKey: captures.imageKey,
    imageDeletedAt: captures.imageDeletedAt,
    resubmissionOf: captures.resubmissionOf,
  },
  groupName: clientGroups.groupName,
  groupId: clientGroups.id,
  clientName: clients.name,
};

export function toDTO(r: { t: typeof transactions.$inferSelect; c: Record<string, unknown> & { id: string; messageTs: Date; senderName: string | null; senderPhone: string | null; caption: string | null; imageDeletedAt: Date | null }; groupName: string | null; groupId: string | null; clientName: string | null }) {
  const t = r.t;
  return {
    id: t.id,
    shortId: t.shortId,
    captureId: t.captureId,
    amountPaise: t.amountPaise,
    txnAt: t.txnAt?.toISOString() ?? null,
    utr: t.utr,
    /** what the model read in the UTR field (kept when it failed validation, so the reviewer can correct it) */
    utrRaw: (t.extractionRaw as { utrRaw?: string | null } | null)?.utrRaw ?? null,
    upiTxnId: t.upiTxnId,
    provider: t.provider,
    txnStatus: t.txnStatus,
    payerName: t.payerName,
    payerVpa: t.payerVpa,
    payeeName: t.payeeName,
    payeeVpa: t.payeeVpa,
    remarks: t.remarks,
    direction: t.direction,
    fieldConfidence: t.fieldConfidence,
    overallConfidence: t.overallConfidence,
    flags: t.validationFlags.map((code) => ({
      code,
      severity: FLAG_META[code as keyof typeof FLAG_META]?.severity ?? 'warning',
      label: describeFlag(code, { utrRaw: (t.extractionRaw as { utrRaw?: string } | null)?.utrRaw ?? t.utr, amountPaise: t.amountPaise } as never),
    })),
    modelUsed: t.modelUsed,
    reviewState: t.reviewState,
    reconState: t.reconState,
    reconConfidence: t.reconConfidence,
    duplicateOf: t.duplicateOf,
    createdAt: t.createdAt.toISOString(),
    senderName: r.c.senderName,
    senderPhone: r.c.senderPhone,
    messageTs: r.c.messageTs.toISOString(),
    caption: r.c.caption,
    imageAvailable: !r.c.imageDeletedAt,
    imageUrl: `/api/captures/${t.captureId}/image`,
    groupName: r.groupName,
    groupId: r.groupId,
    clientName: r.clientName,
    clientId: t.clientId,
  };
}
export type TxnDTO = ReturnType<typeof toDTO>;

export function baseTxnQuery(tx: Tx) {
  return tx
    .select(txnSelect)
    .from(transactions)
    .innerJoin(captures, eq(captures.id, transactions.captureId))
    .leftJoin(clientGroups, eq(clientGroups.id, transactions.clientGroupId))
    .leftJoin(clients, eq(clients.id, transactions.clientId));
}

export async function loadTxn(tx: Tx, firmId: string, id: string) {
  const [r] = await baseTxnQuery(tx).where(and(eq(transactions.firmId, firmId), eq(transactions.id, id)));
  return r ? toDTO(r) : null;
}

export async function loadHistory(tx: Tx, firmId: string, id: string) {
  const edits = await tx
    .select({ id: transactionEdits.id, field: transactionEdits.field, oldValue: transactionEdits.oldValue, newValue: transactionEdits.newValue, at: transactionEdits.createdAt, by: user.name })
    .from(transactionEdits)
    .leftJoin(user, eq(user.id, transactionEdits.userId))
    .where(and(eq(transactionEdits.firmId, firmId), eq(transactionEdits.transactionId, id)))
    .orderBy(desc(transactionEdits.createdAt));
  const events = await tx
    .select({ id: auditLog.id, action: auditLog.action, meta: auditLog.meta, at: auditLog.createdAt, by: user.name })
    .from(auditLog)
    .leftJoin(user, eq(user.id, auditLog.actorUserId))
    .where(and(eq(auditLog.firmId, firmId), eq(auditLog.entity, 'transaction'), eq(auditLog.entityId, id)))
    .orderBy(desc(auditLog.createdAt));
  return {
    edits: edits.map((e) => ({ ...e, at: e.at.toISOString() })),
    events: events.map((e) => ({ ...e, at: e.at.toISOString() })),
  };
}

export async function loadBankMatch(tx: Tx, lineId: string | null) {
  if (!lineId) return null;
  const [l] = await tx.select().from(bankLines).where(eq(bankLines.id, lineId));
  return l ? { id: l.id, postedAt: l.postedAt.toISOString(), narration: l.narration, debitPaise: l.debitPaise, creditPaise: l.creditPaise, utr: l.extractedUtr } : null;
}
