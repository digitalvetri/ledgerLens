/**
 * Client clarifications (Excel / CSV): the client's answers to what was held. Each row finds what it answers and
 * applies it through the same checks as everything else — nothing is forced:
 *  - approve  a document's entries waiting in Review (handwritten…) are approved as read, or with the amount / head given;
 *  - correct  a held / Recheck / Correction document is entered again from the values given (merged with what was read),
 *             and the entry checks run again — an answer that still does not add up stays held with its reason;
 *             a payment record (cheque, advice) or loan EMI answer explains its bank entry;
 *  - ignore   the document is kept only as a supporting paper; its unapproved entries are withdrawn;
 *  - explain  a bank entry (by date + amount, or the statement named) gets its party / head / reason, leaving Suspense.
 * The uploader is the person approving: every change is audit-logged with the row it came from. Safe to run again.
 */
import { readClarifications, type Clarification } from '@ledgerlens/core/clarifications';
import { documentEntry, ENTRY_DOC_TYPES, needsReview, type DocumentEntry } from '@ledgerlens/core/document-entries';
import type { DocType } from '@ledgerlens/core/document-types';
import type { InvoiceRaw } from '@ledgerlens/core/invoice-rows';
import { readSheets } from '@ledgerlens/core';
import { and, auditLog, clientDocuments, clients, eq, ne, notInArray, sql, transactions, withFirm } from '@ledgerlens/db';
import { enqueue, getObject, insertEntry, lockClient, publish, scheduleBooksSync } from '@ledgerlens/server';
import { RECORD_KINDS } from './payment-records';

type Doc = typeof clientDocuments.$inferSelect;
const rs = (p: number) => `₹${(p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`;
const rupees = (p: number | null | undefined) => (p == null ? '' : (p / 100).toFixed(2));
const DAY = 86_400_000;
const ist = (d: Date | null) => (d ? new Date(d.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10) : '');
const base = (f: string) => f.toLowerCase().replace(/^.*[\\/]/, '').trim();

export async function fileClarifications(firmId: string, doc: Doc): Promise<{ state: 'entered' | 'skipped'; note: string; entries: number }> {
  // Answers often come with proofs (one ZIP): they are applied once every other file of the client is read.
  const [busy] = await withFirm(firmId, (tx) => tx.select({ n: sql<number>`count(*)::int` }).from(clientDocuments).where(and(
    eq(clientDocuments.clientId, doc.clientId), ne(clientDocuments.id, doc.id),
    // (a file that failed every try waits for a person: it has a reason, and holds nothing up)
    sql`(${clientDocuments.status} = 'reading' or (${clientDocuments.status} = 'uploaded' and ${clientDocuments.reason} is null) or (${clientDocuments.status} = 'sorted' and ${clientDocuments.result} is null and ${clientDocuments.statementId} is null and ${clientDocuments.docType} <> 'zip_folder'))`)));
  if ((busy?.n ?? 0) > 0 && Date.now() - doc.createdAt.getTime() < 60 * 60_000) {
    await withFirm(firmId, (tx) => tx.update(clientDocuments).set({ result: null, summary: `Client clarifications: waiting for ${busy!.n} other file(s) to be read first` }).where(eq(clientDocuments.id, doc.id)));
    await enqueue('document-sort', { firmId, documentId: doc.id, enter: true }, { jobId: `doc-${doc.id}-wait-${Date.now()}`, delay: 30_000 });
    return { state: 'skipped', note: 'waiting for the other files', entries: 0 };
  }
  const sheets = await readSheets(await getObject(doc.fileKey), doc.fileName);
  const read = sheets.map((s) => readClarifications(s.rows)).find((r) => r.rows.length);
  const save = async (result: NonNullable<Doc['result']>) => {
    await withFirm(firmId, (tx) => tx.update(clientDocuments).set({ result }).where(eq(clientDocuments.id, doc.id)));
    await publish(firmId, { type: 'document', clientId: doc.clientId, documentId: doc.id, status: 'sorted' });
  };
  if (!read) {
    const note = 'No answers found: the sheet needs a File (or Bill no) column and an Action column (approve / correct / ignore / explain)';
    await save({ note, held: true });
    return { state: 'skipped', note, entries: 0 };
  }
  const [client] = await withFirm(firmId, (tx) => tx.select({ name: clients.name, gstin: clients.gstin }).from(clients).where(eq(clients.id, doc.clientId)));
  const allDocs = await withFirm(firmId, (tx) => tx.select().from(clientDocuments).where(and(eq(clientDocuments.clientId, doc.clientId), ne(clientDocuments.id, doc.id))).orderBy(clientDocuments.createdAt));
  const actor = doc.uploadedBy ?? null;

  const done: string[] = [], held: string[] = [];
  let entries = 0;
  for (const c of read.rows) {
    const label = `row ${c.row}${c.file ? ` (${c.file})` : c.ref ? ` (${c.ref})` : ''}`;
    if (c.missing.length) { held.push(`${label}: ${c.missing.join('; ')}`); continue; }
    try {
      const out = await applyOne(firmId, doc, c, allDocs, client ?? { name: '', gstin: null }, actor);
      if (out.ok) { done.push(`${label}: ${out.note}`); entries += out.entries ?? 0; } else held.push(`${label}: ${out.note}`);
    } catch (e) {
      held.push(`${label}: ${(e as Error).message}`);
    }
  }
  await withFirm(firmId, (tx) => tx.insert(auditLog).values({ firmId, actorUserId: actor, action: 'document.clarifications', entity: 'client_document', entityId: doc.id, meta: { solved: done.length, held: held.length } }));
  await scheduleBooksSync(firmId, doc.clientId, 'clarifications');
  const note = [`${done.length} answer(s) applied`, held.length ? `${held.length} not applied — ${held.slice(0, 6).join(' · ')}` : '', done.length ? `applied — ${done.slice(0, 12).join(' · ')}` : '']
    .filter(Boolean).join(' · ');
  await save(held.length ? { note, entries, held: true } : { note, entries });
  return { state: 'entered', note, entries };
}

type Out = { ok: boolean; note: string; entries?: number };

async function applyOne(firmId: string, self: Doc, c: Clarification, docs: Doc[], client: { name: string; gstin: string | null }, actor: string | null): Promise<Out> {
  // The document it answers: by file name, else by a bill / reference number read on it.
  let target: Doc | undefined;
  if (c.file) {
    const want = base(c.file);
    const hits = docs.filter((d) => base(d.fileName) === want);
    target = hits.find((d) => d.result?.held || d.status === 'cant_read' || d.status === 'needs_check') ?? hits[hits.length - 1];
    if (!target) return { ok: false, note: `no uploaded document named "${c.file}"` };
  }
  if (!target && c.ref) {
    const [t] = await withFirm(firmId, (tx) => tx.select({ documentId: transactions.documentId }).from(transactions)
      .where(and(eq(transactions.clientId, self.clientId), sql`upper(${transactions.billNo}) = upper(${c.ref})`, notInArray(transactions.reviewState, ['rejected', 'duplicate']))).limit(1));
    target = t?.documentId ? docs.find((d) => d.id === t.documentId) : undefined;
  }

  // A bank entry (no document, or a statement / payment record / loan paper): explained or split.
  const type = target?.docType ?? null;
  if (!target || type === 'bank_statement' || RECORD_KINDS.has(type ?? '') || type === 'loan' || type === 'cash_book') {
    if (c.action === 'ignore' && target) return ignoreDoc(firmId, target, c, actor);
    if (!c.date || !c.amountPaise) return { ok: false, note: 'a bank entry needs its date and amount' };
    const out = await explainBankEntry(firmId, self, c, actor, target);
    if (out.ok && target) await markDone(firmId, target, `Answered by ${self.fileName} row ${c.row}: ${out.note}`, { filed: 'matched' });
    return out;
  }

  if (c.action === 'ignore') return ignoreDoc(firmId, target, c, actor);
  if (c.action === 'approve' && !c.amountPaise && !c.taxablePaise) return approveDoc(firmId, target, c, actor);
  if (c.action === 'approve' || c.action === 'correct') {
    const kind = (type && ENTRY_DOC_TYPES.has(type as DocType) ? type : c.taxablePaise != null || c.cgstPaise != null || c.igstPaise != null ? 'purchase_bill' : 'expense_bill') as DocType;
    return correctDoc(firmId, target, kind, c, client, actor, self);
  }
  return { ok: false, note: `"${c.action}" does not apply to a ${type ?? 'document'}` };
}

async function markDone(firmId: string, d: Doc, note: string, extra: Partial<NonNullable<Doc['result']>> = {}) {
  await withFirm(firmId, (tx) => tx.update(clientDocuments).set({
    status: 'sorted', reason: null,
    result: { ...(d.result ?? {}), ...extra, held: false, pending: false, note },
  }).where(eq(clientDocuments.id, d.id)));
  await publish(firmId, { type: 'document', clientId: d.clientId, documentId: d.id, status: 'sorted' });
}

async function ignoreDoc(firmId: string, d: Doc, c: Clarification, actor: string | null): Promise<Out> {
  const n = await withFirm(firmId, async (tx) => {
    const r = await tx.update(transactions).set({ reviewState: 'rejected', remarks: `Not posted: client clarification${c.note ? ` — ${c.note}` : ''}`, reviewedBy: actor, reviewedAt: new Date() })
      .where(and(eq(transactions.documentId, d.id), notInArray(transactions.reviewState, ['approved', 'rejected', 'duplicate']))).returning({ id: transactions.id });
    await tx.insert(auditLog).values({ firmId, actorUserId: actor, action: 'document.ignored', entity: 'client_document', entityId: d.id, meta: { row: c.row, withdrawn: r.length } });
    return r.length;
  });
  await markDone(firmId, d, `Kept as a supporting document only, as the client said${c.note ? `: ${c.note}` : ''}`, { filed: 'reference' });
  return { ok: true, note: `ignored${n ? ` (${n} entry withdrawn)` : ''}` };
}

async function approveDoc(firmId: string, d: Doc, c: Clarification, actor: string | null): Promise<Out> {
  const n = await withFirm(firmId, async (tx) => {
    const r = await tx.update(transactions).set({
      reviewState: 'approved', reviewedBy: actor, reviewedAt: new Date(),
      ...(c.head ? { narration: sql`${c.head} || ' · ' || coalesce(${transactions.narration}, '')` } : {}),
      ...(c.party ? { partyName: c.party } : {}),
      remarks: `Approved by client clarification row ${c.row}`,
    }).where(and(eq(transactions.documentId, d.id), eq(transactions.reviewState, 'needs_review'))).returning({ id: transactions.id });
    await tx.insert(auditLog).values({ firmId, actorUserId: actor, action: 'transaction.approved', entity: 'client_document', entityId: d.id, meta: { row: c.row, entries: r.length, via: 'clarifications' } });
    return r.length;
  });
  if (!n) {
    const [posted] = await withFirm(firmId, (tx) => tx.select({ id: transactions.id }).from(transactions).where(and(eq(transactions.documentId, d.id), notInArray(transactions.reviewState, ['rejected', 'duplicate', 'needs_review']))).limit(1));
    return posted ? { ok: true, note: 'already posted' } : { ok: false, note: 'nothing from this document is waiting in Review' };
  }
  await markDone(firmId, d, `Approved by client clarification row ${c.row}`);
  return { ok: true, note: `${n} entry approved` };
}

async function correctDoc(firmId: string, d: Doc, kind: DocType, c: Clarification, client: { name: string; gstin: string | null }, actor: string | null, self: Doc): Promise<Out> {
  // What was read before (if anything) is the base; the answer's values replace it.
  const [prev] = await withFirm(firmId, (tx) => tx.select().from(transactions)
    .where(and(eq(transactions.documentId, d.id), notInArray(transactions.reviewState, ['duplicate']))).orderBy(sql`${transactions.createdAt} desc`).limit(1));
  const tax = (prev?.billTax ?? null) as { partyGstin?: string | null; taxablePaise?: number | null; cgstPaise?: number | null; sgstPaise?: number | null; igstPaise?: number | null } | null;
  let taxable = c.taxablePaise ?? tax?.taxablePaise ?? null;
  let cgst = c.cgstPaise ?? tax?.cgstPaise ?? null, sgst = c.sgstPaise ?? tax?.sgstPaise ?? null, igst = c.igstPaise ?? tax?.igstPaise ?? null;
  if (c.gstType === 'igst' && !c.igstPaise) { igst = (cgst ?? 0) + (sgst ?? 0) + (igst ?? 0); cgst = 0; sgst = 0; }
  if (c.gstType === 'cgst_sgst' && !c.cgstPaise && igst) { cgst = Math.floor(igst / 2); sgst = igst - cgst; igst = 0; }
  const gst = (cgst ?? 0) + (sgst ?? 0) + (igst ?? 0);
  if (taxable == null && c.amountPaise != null && kind !== 'expense_bill' && !gst) taxable = c.amountPaise;
  const total = c.amountPaise ?? (taxable != null ? taxable + gst : prev?.amountPaise ?? null);
  const party = c.party ?? prev?.partyName ?? d.party ?? '';
  const date = c.date ?? (prev?.txnAt ? ist(prev.txnAt) : null);
  if (!total) return { ok: false, note: 'the amount is still not known: give the Amount (or Taxable + GST)' };
  if (!date) return { ok: false, note: 'the date is still not known: give the Date' };
  const [y, m, dd] = date.split('-');
  const sales = kind === 'sales_invoice' || kind === 'credit_note';
  const gstin = c.partyGstin ?? tax?.partyGstin ?? '';
  const raw: InvoiceRaw = {
    seller_name: sales ? client.name : party, seller_gstin: sales ? client.gstin ?? '' : gstin,
    buyer_name: sales ? party : client.name, buyer_gstin: sales ? gstin : client.gstin ?? '',
    invoice_no: c.ref ?? prev?.billNo ?? '', invoice_date: `${dd}/${m}/${y}`, hsn: '',
    description: [c.head, c.note].filter(Boolean).join(' · ') || (prev?.narration ?? '').replace(/ · from .*$/, ''),
    taxable_value: rupees(taxable), cgst: rupees(cgst), sgst: rupees(sgst), igst: rupees(igst), cess: '', round_off: '',
    total: rupees(total), is_credit_or_debit_note: kind === 'credit_note' || kind === 'debit_note',
    payment_printed: prev?.payMode === 'cash' ? 'CASH' : '', handwritten: false, total_printed: true,
    ...(c.gstType === 'igst' ? { place_of_supply: '' } : {}),
  };
  const e: DocumentEntry = documentEntry(raw, kind, client, { receivedAt: d.createdAt });
  // The client's own answer settles handwriting / readability; any other check that still fails holds the entry.
  e.flags = e.flags.filter((f) => !/HANDWRITTEN|UNREADABLE|BILL_TOTAL_MISSING|LOW_CONFIDENCE|DATE_MISSING/.test(f));
  const review = needsReview(e);
  await withFirm(firmId, async (tx) => {
    await lockClient(tx, d.clientId);
    await tx.update(transactions).set({ reviewState: 'rejected', remarks: `Replaced by client clarification row ${c.row}`, reviewedBy: actor, reviewedAt: new Date() })
      .where(and(eq(transactions.documentId, d.id), notInArray(transactions.reviewState, ['rejected', 'duplicate'])));
    const newId = await insertEntry(tx, {
      firmId, clientId: d.clientId, clientGroupId: null, captureId: null, documentId: d.id, source: 'bill',
      reviewState: review ? 'needs_review' : 'approved', reviewedBy: review ? null : actor, reviewedAt: review ? null : new Date(),
      validationFlags: e.flags, amountPaise: e.amountPaise, txnAt: e.txnAt, txnStatus: 'success', direction: e.direction,
      payMode: e.payMode ?? 'unknown', partyName: e.partyName, billNo: e.billNo,
      narration: [e.description, `from ${d.fileName}`, `corrected by ${self.fileName} row ${c.row}`].filter(Boolean).join(' · '),
      billKind: e.kind,
      billTax: e.kind === 'expense' ? null : { partyGstin: e.partyGstin, taxablePaise: e.taxablePaise, cgstPaise: e.cgstPaise, sgstPaise: e.sgstPaise, igstPaise: e.igstPaise },
      accountSource: 'auto', fieldConfidence: { amount: 1, txn_datetime: 1 }, modelUsed: 'client clarification',
    }, null);
    await tx.insert(auditLog).values({ firmId, actorUserId: actor, action: 'transaction.corrected', entity: 'transaction', entityId: newId, meta: { documentId: d.id, clarification: self.id, row: c.row } });
  });
  if (review) {
    const why = e.flags.join(', ');
    await withFirm(firmId, (tx) => tx.update(clientDocuments).set({ status: 'sorted', reason: null, docType: d.docType ?? kind, result: { entries: 1, held: true, note: `Corrected from ${self.fileName} row ${c.row}, but still held: ${why}` } }).where(eq(clientDocuments.id, d.id)));
    return { ok: false, note: `entered again but still held (${why})` };
  }
  await withFirm(firmId, (tx) => tx.update(clientDocuments).set({ docType: d.docType ?? kind }).where(eq(clientDocuments.id, d.id)));
  await markDone(firmId, d, `Corrected from ${self.fileName} row ${c.row}: ${e.partyName ?? ''} ${e.billNo ?? ''} ${rs(e.amountPaise ?? 0)}`.replace(/\s+/g, ' '), { entries: 1 });
  return { ok: true, note: `entered ${rs(e.amountPaise ?? 0)}`, entries: 1 };
}

/** A bank entry (from the statement) gets its party / head — or, for a loan EMI, its interest / principal split. */
async function explainBankEntry(firmId: string, self: Doc, c: Clarification, actor: string | null, target?: Doc): Promise<Out> {
  const day = Date.parse(`${c.date}T00:00:00+05:30`);
  return withFirm(firmId, async (tx) => {
    await lockClient(tx, self.clientId);
    const cands = await tx.select().from(transactions).where(and(
      eq(transactions.clientId, self.clientId), eq(transactions.source, 'statement'), eq(transactions.amountPaise, c.amountPaise!),
      notInArray(transactions.reviewState, ['rejected', 'duplicate']),
      sql`${transactions.txnAt} >= ${new Date(day - 3 * DAY).toISOString()}::timestamptz and ${transactions.txnAt} < ${new Date(day + 4 * DAY).toISOString()}::timestamptz`,
      ...(c.direction ? [eq(transactions.direction, c.direction === 'in' ? 'inflow' : 'outflow')] : []),
    ));
    const exact = cands.filter((t) => ist(t.txnAt) === c.date);
    const pick = exact.length === 1 ? exact[0] : cands.length === 1 ? cands[0] : null;
    if (!pick) return { ok: false, note: cands.length ? `${cands.length} bank entries of ${rs(c.amountPaise!)} near ${c.date}: give the exact date or In / Out` : `no bank entry of ${rs(c.amountPaise!)} near ${c.date}` };
    const loan = c.interestPaise != null || c.principalPaise != null || target?.docType === 'loan';
    if (loan) {
      const interest = c.interestPaise ?? (c.principalPaise != null ? c.amountPaise! - c.principalPaise : null);
      const principal = c.principalPaise ?? (interest != null ? c.amountPaise! - interest : null);
      if (interest == null || principal == null || interest + principal !== c.amountPaise) return { ok: false, note: `interest + principal must equal the EMI ${rs(c.amountPaise!)}` };
      const lender = c.party ?? pick.partyName?.replace(/ \(loan\)$/, '') ?? 'Loan';
      await tx.update(transactions).set({ category: 'loan_emi', partyName: `${lender} (loan)`, billTax: { partyGstin: null, taxablePaise: null, cgstPaise: null, sgstPaise: null, igstPaise: null, loan: { lender, kind: 'emi', principalPaise: principal, interestPaise: interest } } as never, updatedAt: new Date() }).where(eq(transactions.id, pick.id));
    } else {
      if (!c.party && !c.head) return { ok: false, note: 'say who it was from / to (Party) or what it was for (Head)' };
      await tx.update(transactions).set({
        ...(c.party ? { partyName: c.party } : {}),
        narration: [c.head, c.note, pick.narration].filter(Boolean).join(' · '), updatedAt: new Date(),
      }).where(eq(transactions.id, pick.id));
    }
    await tx.insert(auditLog).values({ firmId, actorUserId: actor, action: 'transaction.explained', entity: 'transaction', entityId: pick.id, meta: { clarification: self.id, row: c.row } });
    return { ok: true, note: loan ? `EMI ${rs(c.amountPaise!)} split` : `bank entry ${rs(c.amountPaise!)} on ${ist(pick.txnAt)} → ${c.party ?? c.head}` };
  });
}

