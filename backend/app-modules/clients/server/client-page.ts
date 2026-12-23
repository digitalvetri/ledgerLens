import 'server-only';
import { and, bankStatements, captures, clientGroups, clients, desc, eq, exports, ne, or, sql, transactions } from '@ledgerlens/db';
import { explainedIn } from '@ledgerlens/server/bank-line-explained';
import type { FirmContext } from '../../shared/server/context';
import { notHeldElsewhere } from '../../review/server/review-filter';

/** Client detail page: the client, its groups, period stats, statements, exports and recent photos; null when not in this firm. */
export async function loadClientPage(c: FirmContext, id: string, start: Date, end: Date) {
  const d = await c.db(async (tx) => {
    const [cl] = await tx.select().from(clients).where(and(eq(clients.firmId, c.firmId), eq(clients.id, id)));
    if (!cl) return null;
    const groups = await tx.select().from(clientGroups).where(and(eq(clientGroups.firmId, c.firmId), eq(clientGroups.clientId, id)));
    const [stats] = (await tx.execute(sql`
      select count(*)::int as total,
        count(*) filter (where review_state = 'needs_review' and ${notHeldElsewhere()})::int as review,
        coalesce(sum(amount_paise) filter (where direction = 'inflow' and review_state in ('auto_approved','approved')), 0)::bigint as "in",
        coalesce(sum(amount_paise) filter (where direction <> 'inflow' and review_state in ('auto_approved','approved')), 0)::bigint as "out",
        count(*) filter (where recon_state = 'unmatched')::int as unmatched
      from transactions where firm_id = ${c.firmId} and client_id = ${id} and ${explainedIn('transactions')} and txn_at >= ${start.toISOString()}::timestamptz and txn_at < ${end.toISOString()}::timestamptz`)) as unknown as { total: number; review: number; in: string; out: string; unmatched: number }[];
    const stmts = await tx.select().from(bankStatements).where(and(eq(bankStatements.firmId, c.firmId), eq(bankStatements.clientId, id))).orderBy(desc(bankStatements.createdAt));
    const exps = await tx.select().from(exports).where(and(eq(exports.firmId, c.firmId), eq(exports.clientId, id))).orderBy(desc(exports.createdAt)).limit(20);
    const photos = await tx
      .select({ id: captures.id, status: captures.status, senderName: captures.senderName, senderPhone: captures.senderPhone, messageTs: captures.messageTs, caption: captures.caption, kind: captures.kind, textBody: captures.textBody, error: captures.error, imageKey: captures.imageKey, originalKey: captures.originalKey, mime: captures.mime, docName: captures.documentName, deleted: captures.imageDeletedAt, txnId: transactions.id, reviewState: transactions.reviewState,
        // Sent on WhatsApp and filed under Documents (sales bills, challans, returns…): it was used, it is no "other image".
        filed: sql<boolean>`exists (select 1 from client_documents d where d.capture_id = "captures"."id" and d.doc_type is distinct from 'other')` })
      .from(captures)
      .leftJoin(transactions, eq(transactions.captureId, captures.id))
      .where(and(eq(captures.firmId, c.firmId), eq(captures.clientId, id), or(ne(captures.kind, 'text'), ne(captures.status, 'not_entry'))))
      .orderBy(desc(captures.messageTs))
      .limit(60);
    return { cl, groups, stats: stats!, stmts, exps, photos };
  });
  if (!d) return null;
  return {
    client: { id: d.cl.id, name: d.cl.name, code: d.cl.code, gstin: d.cl.gstin, notes: d.cl.notes, companyName: d.cl.companyName, contactName: d.cl.contactName, email: d.cl.email, phone: d.cl.phone },
    groups: d.groups.map((g) => ({ id: g.id, name: g.groupName, captureEnabled: g.captureEnabled, botIsAdmin: g.botIsAdmin })),
    stats: { total: d.stats.total, review: d.stats.review, inPaise: Number(d.stats.in), outPaise: Number(d.stats.out), unmatched: d.stats.unmatched },
    statements: d.stmts.map((s) => ({ id: s.id, bank: s.bankName, rows: s.rowCount, from: s.periodStart?.toISOString() ?? null, to: s.periodEnd?.toISOString() ?? null, status: s.status })),
    exports: d.exps.map((e) => ({ id: e.id, status: e.status, fileName: e.fileName, createdAt: e.createdAt.toISOString() })),
    photos: d.photos.map((x) => ({ id: x.id, status: x.status === 'not_payment' && x.filed ? 'document' : x.status, sender: x.senderName ?? x.senderPhone ?? null, at: x.messageTs.toISOString(), caption: x.caption, error: x.error, hasImage: !!(x.imageKey || x.originalKey) && !x.deleted, isPdf: x.mime === 'application/pdf', docName: x.docName, txnId: x.txnId, text: x.kind === 'text' ? (x.textBody ?? '') : null, duplicate: x.reviewState === 'duplicate' })),
  };
}
