import 'server-only';
import type { AccountingIntent } from '@ledgerlens/core/caption-accounting';
import { describeFlag, FLAG_META } from '@ledgerlens/core';
import { auditLog, bankLines, captures, clientDocuments, clientGroups, clients, desc, entryProofs, eq, transactionEdits, transactions, user, and, type Tx } from '@ledgerlens/db';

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
    kind: captures.kind,
    textBody: captures.textBody,
    mime: captures.mime,
  },
  groupName: clientGroups.groupName,
  groupId: clientGroups.id,
  clientName: clients.name,
  /** mime of the uploaded file when the entry came from Client Documents (no WhatsApp capture) */
  docMime: clientDocuments.mime,
  docName: clientDocuments.fileName,
};

/** An uploaded Excel / CSV: it has rows to show, not a picture. */
export const isSheetFile = (name: string | null | undefined, mime: string | null | undefined) => /\.(xlsx|csv)$/i.test(name ?? '') || /spreadsheetml|text\/csv/.test(mime ?? '');

type CapturePart = { id: string; messageTs: Date; senderName: string | null; senderPhone: string | null; caption: string | null; imageDeletedAt: Date | null; kind?: string | null; textBody?: string | null; mime?: string | null };
export interface BillInfo { merchant: string | null; gstin: string | null; billNo: string | null; billDate: string | null; total: string | null; totalsSeen: string[]; payMode: string | null; cardLast4: string | null }

export function toDTO(r: { t: typeof transactions.$inferSelect; c: (Record<string, unknown> & CapturePart) | null; groupName: string | null; groupId: string | null; clientName: string | null; docMime?: string | null; docName?: string | null }) {
  const t = r.t;
  const raw = (t.extractionRaw ?? {}) as { documentType?: string; attempts?: { raw?: { bill?: Record<string, unknown> | null } }[]; candidates?: string[]; caption?: { acct?: AccountingIntent } };
  const acct = raw.caption?.acct;
  const billRaw = t.source === 'bill' ? (raw.attempts?.[raw.attempts.length - 1]?.raw?.bill ?? null) : null;
  const bill: BillInfo | null = billRaw
    ? {
        merchant: (billRaw.merchant_name as string) ?? null,
        gstin: (billRaw.merchant_gstin as string) ?? null,
        billNo: (billRaw.bill_no as string) ?? null,
        billDate: (billRaw.bill_date as string) ?? null,
        total: (billRaw.total_amount as string) ?? null,
        totalsSeen: (billRaw.totals_seen as string[]) ?? [],
        payMode: (billRaw.pay_mode_printed as string) ?? null,
        cardLast4: (billRaw.card_last4 as string) ?? null,
      }
    : null;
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
    senderName: r.c?.senderName ?? null,
    senderPhone: r.c?.senderPhone ?? null,
    messageTs: (r.c?.messageTs ?? t.createdAt).toISOString(),
    caption: r.c?.caption ?? null,
    // An entry from an uploaded document (Clients → Documents) has no WhatsApp capture: its proof is the uploaded file.
    imageAvailable: r.c ? r.c.kind !== 'text' && !r.c.imageDeletedAt : !!t.documentId,
    imageUrl: t.captureId || !t.documentId ? `/api/captures/${t.captureId}/image` : `/api/documents/${t.documentId}/file`,
    isPdf: (r.c ? r.c.mime : r.docMime) === 'application/pdf',
    /** the Excel / CSV file this entry is a row of */
    sheetUrl: t.documentId && isSheetFile(r.docName, r.docMime) ? `/api/documents/${t.documentId}/file` : null,
    textBody: r.c?.kind === 'text' ? (r.c.textBody ?? null) : null,
    source: t.source,
    partyName: t.partyName,
    narration: t.narration,
    payMode: t.payMode,
    billNo: t.billNo,
    cardLast4: t.cardLast4,
    accountId: t.accountId,
    accountSource: t.accountSource,
    bill,
    sameCandidates: t.validationFlags.includes('POSSIBLE_SAME_PAYMENT') ? (raw.candidates ?? []) : [],
    /** a move between the client's own accounts that waits for a person to say which ones */
    ownMove: t.reviewState === 'needs_review' && !t.transferId && (t.validationFlags.includes('BANK_UNCLEAR') || (t.validationFlags.includes('LEDGER_UNCLEAR') && !!(acct?.contra || acct?.ownMove)))
      ? { from: acct?.contra?.from === 'cash' ? 'cash' : (acct?.contra?.fromId ?? ''), to: acct?.contra?.to === 'cash' ? 'cash' : (acct?.contra?.toId ?? '') }
      : null,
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
    .leftJoin(captures, eq(captures.id, transactions.captureId))
    .leftJoin(clientDocuments, eq(clientDocuments.id, transactions.documentId))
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

/** Every proof of an entry (screenshot / bill / message), primary first. */
export async function loadProofs(tx: Tx, entryId: string) {
  const rows = await tx
    .select({ captureId: entryProofs.captureId, kind: entryProofs.kind, isPrimary: entryProofs.isPrimary, messageTs: captures.messageTs, sender: captures.senderName, textBody: captures.textBody, mime: captures.mime, deleted: captures.imageDeletedAt })
    .from(entryProofs)
    .innerJoin(captures, eq(captures.id, entryProofs.captureId))
    .where(eq(entryProofs.transactionId, entryId))
    .orderBy(desc(entryProofs.isPrimary), entryProofs.createdAt);
  return rows.map((r) => ({ captureId: r.captureId, kind: r.kind, isPrimary: r.isPrimary, at: r.messageTs.toISOString(), sender: r.sender, text: r.kind === 'text' ? r.textBody : null, isPdf: r.mime === 'application/pdf', available: !r.deleted }));
}
