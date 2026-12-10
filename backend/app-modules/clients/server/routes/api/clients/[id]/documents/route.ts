import { and, clientDocuments, clients, desc, eq, sql } from '@ledgerlens/db';
import { CORRECTION_FLAGS, RECHECK_FLAGS } from '@ledgerlens/core/validate';
import { statementLinesSql } from '../../../../../statement-progress';
import { arr, notHeldElsewhere } from '../../../../../../../review/server/review-filter';
import { apiFirm, HttpError, route } from '../../../../../../../shared/server/context';
import { MAX_DOCUMENT_BYTES, storeDocument } from '../../../../../documents';

/** The client's documents, newest first. */
export const GET = route(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const c = await apiFirm('read');
  const rows = await c.db((tx) =>
    tx.select({
      id: clientDocuments.id, parentId: clientDocuments.parentId, fileName: clientDocuments.fileName, mime: clientDocuments.mime, bytes: clientDocuments.bytes,
      status: clientDocuments.status, docType: clientDocuments.docType, typeSource: clientDocuments.typeSource, confidence: clientDocuments.confidence,
      reason: clientDocuments.reason, period: clientDocuments.period, party: clientDocuments.party, summary: clientDocuments.summary,
      uploadedBy: clientDocuments.uploadedBy, createdAt: clientDocuments.createdAt, result: clientDocuments.result,
      // A statement's lines and how far each got: explained (a live entry carries it — a matched proof or its own
      // statement entry), held in Review, posted only to a "not known" ledger (Suspense / Bank not known yet), in Books.
      statement: sql<{ parseStatus: string; parseError: string | null; rows: number; status: string; lines: { total: number; unexplained: number; held: number; unknown: number; posted: number; ignored: number } } | null>`(
        select json_build_object('parseStatus', s.parse_status, 'parseError', s.parse_error, 'status', s.status,
          'rows', (select count(*) from bank_lines l where l.statement_id = s.id),
          'lines', ${statementLinesSql(sql`s.id`)})
        from bank_statements s where s.id = "client_documents"."statement_id")`,
      // Ledger entries read from it, and how far they got (columns fully qualified: a bare "id" binds to the inner table): in Books only once the voucher has posted.
      // Held entries split by why: Review (a person interprets), Recheck (a value unreadable), held for correction.
      books: sql<{ entries: number; review: number; recheck: number; held: number; heldFlags: string[] | null; posted: number; failed: number; missing: number } | null>`(
        select json_build_object(
          'entries', count(*),
          'review', count(*) filter (where t.review_state = 'needs_review' and ${notHeldElsewhere('t')}),
          'recheck', count(*) filter (where t.review_state = 'needs_review' and not ${notHeldElsewhere('t')} and t.validation_flags && ${arr(RECHECK_FLAGS)}),
          'held', count(*) filter (where t.review_state = 'needs_review' and not ${notHeldElsewhere('t')} and not t.validation_flags && ${arr(RECHECK_FLAGS)}),
          'heldFlags', (select array_agg(distinct f) from transactions t2, unnest(t2.validation_flags) f
            where t2.document_id = "client_documents"."id" and t2.review_state = 'needs_review' and f = any(${arr([...RECHECK_FLAGS, ...CORRECTION_FLAGS])})),
          'missing', count(*) filter (where t.review_state = 'needs_review' and not ${notHeldElsewhere('t')} and exists (select 1 from unnest(t.validation_flags) f where f like '%MISSING%' and f not in ('AMOUNT_MISSING', 'BILL_TOTAL_MISSING'))),
          'posted', count(*) filter (where exists (select 1 from de_capture_postings p where p.transaction_id = t.id and p.status = 'posted')),
          'failed', count(*) filter (where exists (select 1 from de_capture_postings p where p.transaction_id = t.id and p.status = 'failed')))
        from transactions t
        where t.document_id = "client_documents"."id" and t.review_state not in ('rejected', 'duplicate'))`,
    }).from(clientDocuments).where(and(eq(clientDocuments.firmId, c.firmId), eq(clientDocuments.clientId, id))).orderBy(desc(clientDocuments.createdAt)).limit(5000),
  );
  return Response.json({ documents: rows });
});

/** Bulk upload: any file kind is accepted and kept; the worker sorts it (or files it under "Can't read"). */
export const POST = route(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const c = await apiFirm('review');
  const [cl] = await c.db((tx) => tx.select({ id: clients.id }).from(clients).where(and(eq(clients.firmId, c.firmId), eq(clients.id, id))));
  if (!cl) throw new HttpError(404, 'client not found');
  const form = await req.formData();
  const files = form.getAll('files').filter((f): f is File => f instanceof File);
  if (!files.length) throw new HttpError(400, 'Choose at least one file');
  // Optional: what these files are / what they are for — one description for every file of this upload.
  const description = typeof form.get('description') === 'string' ? String(form.get('description')).trim() || null : null;
  const ids: string[] = [];
  const skipped: { name: string; reason: string }[] = [];
  for (const f of files) {
    if (f.size > MAX_DOCUMENT_BYTES) {
      skipped.push({ name: f.name, reason: 'Larger than 100 MB' });
      continue;
    }
    ids.push(await storeDocument(c.db, { firmId: c.firmId, clientId: id, userId: c.user.id, file: f, description }));
  }
  return Response.json({ ids, skipped }, { status: ids.length ? 201 : 400 });
});
