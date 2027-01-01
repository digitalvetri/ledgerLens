/**
 * Client Documents → Ledger. A sorted invoice / bill / note document is read invoice by invoice (a PDF may hold many);
 * each one becomes a Ledger entry by the fixed rules of core/document-entries (side, kind, GST, checks). The same
 * invoice already in the Ledger (from WhatsApp, an earlier upload…) is not entered again. Entries with a problem wait
 * in Review; the rest go to Books through the usual automatic sync. The document only shows "in Books" once every
 * entry's voucher has posted (see the documents list).
 */
import { AnthropicInvoiceExtractor, MockInvoiceExtractor, type InvoiceExtractor } from '@ledgerlens/core/invoice-extractor';
import { documentEntry, ENTRY_DOC_TYPES, isPaymentEntry, needsReview, sameInvoice, samePaymentFor, splitByHead, type DocumentEntry } from '@ledgerlens/core/document-entries';
import { FLAGS } from '@ledgerlens/core/validate';
import { businessNameMatches } from '@ledgerlens/core/extraction/bill';
import { docPurpose, type DocType } from '@ledgerlens/core/document-types';
import { docTypeLabel } from '@ledgerlens/core/documents';
import { isoOf } from '@ledgerlens/core/doc-facts';
import { DEFAULT_TZ } from '@ledgerlens/core/dates';
import { factsFor } from './doc-facts-reader';
import { readFacts, fileChallan, fileGst, fileLoan, filePartyStatement, fileAssetsDoc, fileOrder, fileReference, fileTds, registerPlan } from './doc-matching';
import { randomUUID } from 'node:crypto';
import { and, auditLog, bankStatements, captures, clientDocuments, clients, eq, inArray, firms, isNotNull, isNull, ne, notInArray, or, sql, transactions, withFirm } from '@ledgerlens/db';
import { bumpUsage, decideMerge, enqueue, firmKeys, getObject, insertEntry, keys, lockClient, logger, publish, putObject, RETRY, scheduleBooksSync } from '@ledgerlens/server';
import { mimeOf } from './documents';
import { fileCashBook, settleByCashBook } from './cash-book';
import { fileClarifications } from './clarifications';
import { fileRecords, RECORD_KINDS, type RecordsKind } from './payment-records';
import { readSheets } from '@ledgerlens/core';
import { registerInvoices, registerSheets } from '@ledgerlens/core/register-invoices';
import { REGISTER_READ, registerEntryOf } from './register-entry';
import { readOnce } from './read-once';
import { commonGstin, ownGstin, pdfInvoices, setGstinIfBlank, TALLY_READ, type PdfInvoices } from './tally';
import { oneDay } from './evidence';
import { captionOfDocument, captionRaw } from './caption';
import { captionChecks } from '@ledgerlens/core/caption';
import type { InvoiceRaw } from '@ledgerlens/core/invoice-rows';

export const ENTRY_ACTOR = 'documents';
const READABLE = /^(application\/pdf|image\/(jpeg|png|webp|gif))$/;

const extractors = new Map<string, InvoiceExtractor>();
async function extractorFor(firmId: string): Promise<InvoiceExtractor | null> {
  if ((process.env.EXTRACTOR ?? 'mock') === 'mock') return new MockInvoiceExtractor();
  const { anthropicKey } = await withFirm(firmId, (tx) => firmKeys(tx, firmId));
  if (!anthropicKey) return null;
  let x = extractors.get(anthropicKey);
  if (!x) {
    // Invoices carry the money: read with the stronger model.
    x = new AnthropicInvoiceExtractor(anthropicKey, process.env.ANTHROPIC_MODEL_FALLBACK ?? 'claude-sonnet-5-5');
    if (extractors.size > 200) extractors.clear();
    extractors.set(anthropicKey, x);
  }
  return x;
}

/** A PDF longer than this is read in parts of PAGES_A_TIME pages. */
const LONG_FILE = 12;
const PAGES_A_TIME = 8;

export type EnterOutcome = { state: 'entered' | 'not_invoice' | 'skipped' | 'failed'; entries?: number; duplicates?: number; review?: number; note?: string };

/** Reads the document's invoices into the Ledger. Safe to run again: earlier entries from it are replaced. */
export async function enterDocument(firmId: string, documentId: string, deps: { extractor?: InvoiceExtractor } = {}): Promise<EnterOutcome> {
  const [doc] = await withFirm(firmId, (tx) => tx.select().from(clientDocuments).where(eq(clientDocuments.id, documentId)));
  if (!doc || doc.status !== 'sorted' || !doc.docType) return { state: 'skipped' };
  if (doc.docType === 'bank_statement') return fileStatement(firmId, doc);
  if (OPENING_KIND[doc.docType]) return fileOpenings(firmId, doc, OPENING_KIND[doc.docType]!);
  if (doc.docType === 'cash_book') {
    const r = await fileCashBook(firmId, doc);
    return { state: r.state, entries: r.entries, note: r.note };
  }
  if (RECORD_KINDS.has(doc.docType)) {
    const r = await fileRecords(firmId, doc, doc.docType as RecordsKind);
    return { state: r.state, entries: r.entries, note: r.note };
  }
  // Documents that match / reconcile with what the Ledger holds, or are only kept: never a new invoice entry.
  if (doc.docType === 'client_clarifications') return fileClarifications(firmId, doc);
  if (doc.docType === 'salary' || doc.docType === 'attendance') return filePayrollDoc(firmId, doc);
  if (doc.docType === 'tax_challan') return fileChallan(firmId, doc);
  if (doc.docType === 'loan') return fileLoan(firmId, doc);
  if (doc.docType === 'gst_return' || doc.docType === 'gst_2b') return fileGst(firmId, doc);
  if (doc.docType === 'tds') return fileTds(firmId, doc);
  if (doc.docType === 'party_statement') return filePartyStatement(firmId, doc);
  if (doc.docType === 'asset_register' || doc.docType === 'asset_disposal') return fileAssetsDoc(firmId, doc);
  if (doc.docType === 'purchase_order' || doc.docType === 'sales_order') return fileOrder(firmId, doc);
  if (docPurpose(doc.docType) === 'reference') return fileReference(firmId, doc, docTypeLabel(doc.docType));
  // A register is a list of invoices: each row goes through the same entry checks as an invoice read from a PDF.
  const REGISTER: Record<string, { side: 'sales' | 'purchase'; as: DocType }> = {
    sales_register: { side: 'sales', as: 'sales_invoice' },
    purchase_register: { side: 'purchase', as: 'purchase_bill' },
  };
  let register: (typeof REGISTER)[string] | undefined = REGISTER[doc.docType];
  if (!register && !ENTRY_DOC_TYPES.has(doc.docType as DocType)) return { state: 'not_invoice' };
  const save = async (result: NonNullable<typeof doc.result>) => {
    await withFirm(firmId, (tx) => tx.update(clientDocuments).set({ result }).where(eq(clientDocuments.id, documentId)));
    await publish(firmId, { type: 'document', clientId: doc.clientId, documentId, status: 'sorted' });
  };
  const mime = mimeOf(doc.fileName, doc.mime);
  const sheet = /spreadsheet|excel|csv|text\/plain/.test(mime) || /\.(xlsx|csv)$/i.test(doc.fileName);
  if (register && !sheet && !READABLE.test(mime)) {
    const note = 'A register is read from Excel / CSV (or a PDF / photo of it): upload it in one of those';
    await save({ note });
    return { state: 'skipped', note };
  }
  if (!sheet && !READABLE.test(mime)) {
    const note = 'Only PDF or photo invoices are entered automatically: enter this one in Books, or upload it as a PDF';
    await save({ note });
    return { state: 'skipped', note };
  }
  const [clientRow] = sheet ? await withFirm(firmId, (tx) => tx.select({ name: clients.name, gstin: clients.gstin }).from(clients).where(eq(clients.id, doc.clientId))) : [];
  let sheetsSkipped: string[] = [];
  let cancelled: string[] = [], unread: string[] = [];
  let sheetRead: { invoices: InvoiceRaw[]; costMicroUsd?: number; model?: string } | null = null;
  if (sheet) {
    const side = register?.side ?? (doc.docType === 'sales_invoice' || doc.docType === 'credit_note' ? 'sales' : 'purchase');
    const file = await getObject(doc.fileKey);
    const sheets = await readSheets(file, doc.fileName);
    const got = registerSheets(sheets, side, clientRow ?? { name: '' });
    sheetsSkipped = got.skipped;
    cancelled = got.cancelled;
    unread = got.unread;
    if (!got.invoices.length) {
      const note = `The register's columns were not found: it needs ${registerInvoices([], side, { name: '' }).missing[0]}${sheetsSkipped.length ? ` — not read: ${sheetsSkipped.join(', ')}` : ''}`;
      await save({ note });
      return { state: 'skipped', note };
    }
    sheetRead = { invoices: got.invoices, costMicroUsd: 0, model: REGISTER_READ };
  }
  let read: { invoices: InvoiceRaw[]; costMicroUsd?: number; model?: string };
  let client = clientRow;
  // Caption first: a file sent on WhatsApp is read with its caption as context, and the caption decides the purpose.
  const said = await captionOfDocument(firmId, doc);
  const file = sheetRead ? null : await getObject(doc.fileKey);
  // Invoices that carry their own text (Tally) are read from it exactly; only the pages that do not go to the AI.
  const pdf: PdfInvoices | null = file ? await pdfInvoices(file, mime) : null;
  const tally = pdf?.tally ?? null;
  // "Sales register" on a file whose pages are the invoices themselves: each invoice is entered, as from any bill.
  if (register && !sheetRead && (tally || pdf?.bundle)) {
    const as = register.as;
    register = undefined;
    doc.docType = as;
    await withFirm(firmId, (tx) => tx.update(clientDocuments).set({ docType: as }).where(eq(clientDocuments.id, documentId)));
  }
  if (sheetRead) read = sheetRead;
  else if (tally && !tally.unread.length) {
    [client] = await withFirm(firmId, (tx) => tx.select({ name: clients.name, gstin: clients.gstin }).from(clients).where(eq(clients.id, doc.clientId)));
    read = { invoices: tally.invoices, costMicroUsd: 0, model: TALLY_READ };
  } else {
    const extractor = deps.extractor ?? (await extractorFor(firmId));
    if (!extractor) {
      const note = 'No AI key (Settings → API keys): invoices not read';
      await save({ note });
      return { state: 'skipped', note };
    }

    [client] = await withFirm(firmId, (tx) => tx.select({ name: clients.name, gstin: clients.gstin }).from(clients).where(eq(clients.id, doc.clientId)));
    try {
      // The invoices of a file are read once: a retry or re-run of this step reuses the saved read.
      const part = (kind: string, pages?: string) => readOnce({ firmId, clientId: doc.clientId, sha256: doc.sha256, kind }, async () => extractor.extract({ file: file!, mime, caption: said?.caption || null, ...(pages ? { pages } : {}) }));
      // A long file does not fit one reading: it is read a few pages at a time, each part saved as it is done.
      const todo = tally ? tally.unread : pdf && pdf.pages > LONG_FILE ? Array.from({ length: pdf.pages }, (_, i) => i + 1) : null;
      if (todo) {
        const parts: { invoices: InvoiceRaw[]; costMicroUsd?: number; model?: string }[] = tally ? [{ invoices: tally.invoices, model: TALLY_READ }] : [];
        for (let i = 0; i < todo.length; i += PAGES_A_TIME) {
          const some = todo.slice(i, i + PAGES_A_TIME);
          parts.push(await part(`invoices:p${some[0]}-${some.at(-1)}`, some.join(', ')));
        }
        // The same invoice seen from two parts counts once.
        const seen = new Set<string>();
        const key = (r: InvoiceRaw) => [r.seller_gstin || r.seller_name, r.invoice_no, r.total].join('|').toUpperCase().replace(/[^A-Z0-9|.]/g, '');
        read = { invoices: parts.flatMap((p) => p.invoices).filter((r) => !r.invoice_no.trim() || (!seen.has(key(r)) && !!seen.add(key(r)))), costMicroUsd: parts.reduce((n, p) => n + (p.costMicroUsd ?? 0), 0), model: parts.at(-1)?.model };
      } else read = await part('invoices');
    } catch (e) {
      const msg = (e as Error).message ?? '';
      if (/\b401\b|authentication|credit balance|billing|\b400\b|refused|invalid/i.test(msg)) {
        const note = /\b400\b|refused|invalid/i.test(msg) ? 'The invoices on this file could not be read' : 'The AI key did not work (Settings → API keys): invoices not read';
        await save({ note });
        return { state: 'failed', note };
      }
      throw e; // transient: the job retries
    }
  }
  // The client's own invoices print its GSTIN: kept on the client when it has none.
  // (A User login may have signed up under another name: then the one GSTIN on all its bills says it.)
  if (client && !client.gstin) {
    const [f] = await withFirm(firmId, (tx) => tx.select({ kind: firms.kind }).from(firms).where(eq(firms.id, firmId)));
    const g = (tally && ownGstin(tally.invoices, client.name)) || (f?.kind === 'user' ? commonGstin(read.invoices) : null);
    if (g && (await setGstinIfBlank(firmId, doc.clientId, g, documentId))) client = { ...client, gstin: g };
  }
  // Recheck: printed invoices with illegible parts — the document says exactly which parts need a clearer copy.
  const illegible = read.invoices
    .filter((r) => !r.handwritten && (r.unreadable ?? []).length)
    .map((r) => `${r.invoice_no || 'an invoice'}: ${(r.unreadable ?? []).join(', ')}`);
  if (illegible.length) {
    await withFirm(firmId, (tx) => tx.update(clientDocuments).set({ reason: `Send a clearer copy of — ${illegible.join('; ')}` }).where(eq(clientDocuments.id, documentId)));
  }
  if (read.costMicroUsd) await withFirm(firmId, (tx) => bumpUsage(tx, firmId, { sonnet: 1, costMicroUsd: read.costMicroUsd }, { documentId }));
  if (!read.invoices.length) {
    const note = 'No invoice found on this file';
    await save({ note });
    return { state: 'entered', entries: 0, note };
  }

  // A register: rows already in the Ledger are only checked; an Excel / CSV row that is not there yet is entered.
  let toEnter = read.invoices;
  let plan: Awaited<ReturnType<typeof registerPlan>> | null = null;
  if (register) {
    plan = await registerPlan(firmId, doc, read.invoices, register.side, !!sheetRead);
    toEnter = plan.enter;
  }
  const docType = (register?.as ?? doc.docType) as DocType;
  const out = await withFirm(firmId, async (tx) => {
    // Two files holding the same invoice, entered at once: the second waits and then finds the first one's entry.
    await lockClient(tx, doc.clientId);
    // Entries made from an earlier read of this document go first (not ones a person has approved since).
    const earlier = await tx
      .update(transactions)
      .set({ reviewState: 'rejected', remarks: 'Replaced: the document was read again', reviewedBy: ENTRY_ACTOR, reviewedAt: new Date() })
      .where(and(eq(transactions.firmId, firmId), eq(transactions.documentId, documentId), notInArray(transactions.reviewState, ['approved', 'rejected', 'duplicate']),
        // Only entries this document made itself: a payment it was merged into (a screenshot, a bank line) stays.
        eq(transactions.source, 'bill'), isNull(transactions.captureId)))
      .returning({ id: transactions.id });
    // The bills already in the Ledger. A payment that names a bill (a bank line, a payment / cash list row) is not one:
    // the bill arriving after it is merged into it below, never dropped as its duplicate.
    const withBillNo = await tx
      .select({ id: transactions.id, billKind: transactions.billKind, billNo: transactions.billNo, amountPaise: transactions.amountPaise, partyName: transactions.partyName, billTax: transactions.billTax, source: transactions.source, bankLineId: transactions.bankLineId, fromDoc: clientDocuments.docType })
      .from(transactions)
      .leftJoin(clientDocuments, eq(clientDocuments.id, transactions.documentId))
      .where(and(eq(transactions.firmId, firmId), eq(transactions.clientId, doc.clientId), isNotNull(transactions.billNo), notInArray(transactions.reviewState, ['rejected', 'duplicate'])));
    const paying = (t: (typeof withBillNo)[number]) => isPaymentEntry({ ...t, docPurpose: t.fromDoc ? docPurpose(t.fromDoc) : null });
    const inLedger = withBillNo.filter((t) => !paying(t));
    const payments = withBillNo.filter(paying);
    // Handwritten slips usually carry no bill number, so they are checked two other ways: the same photo uploaded
    // before, and an entry from a bill with the same kind, amount and day. Both only flag: a person decides in Review.
    const samePhoto = doc.sha256
      ? (await tx.select({ id: clientDocuments.id }).from(clientDocuments).where(and(eq(clientDocuments.firmId, firmId), eq(clientDocuments.clientId, doc.clientId), eq(clientDocuments.sha256, doc.sha256), ne(clientDocuments.id, documentId)))).length > 0
      : false;
    // The same file sent on WhatsApp first (other channel) and still in the books: every entry from it is flagged.
    const sentOnWhatsApp = doc.sha256
      ? (await tx.select({ id: captures.id }).from(captures).innerJoin(transactions, eq(transactions.captureId, captures.id))
          .where(and(eq(captures.firmId, firmId), eq(captures.imageSha256, doc.sha256), notInArray(transactions.reviewState, ['rejected', 'duplicate']))).limit(1)).length > 0
      : false;
    // The very same file (same bytes) uploaded before and its entries are live: this copy is the same document, read
    // the same way, so it makes none (a person who rejected those entries can upload it again). A file first sent on
    // WhatsApp was read another way (one entry per photo), so its entries are flagged for Review instead (below).
    const copyOfEntered = doc.sha256
      ? (await tx.select({ id: transactions.id }).from(transactions)
          .innerJoin(clientDocuments, eq(clientDocuments.id, transactions.documentId))
          .where(and(eq(transactions.firmId, firmId), eq(transactions.clientId, doc.clientId), notInArray(transactions.reviewState, ['rejected', 'duplicate']),
            eq(clientDocuments.sha256, doc.sha256), ne(clientDocuments.id, documentId)))
          .limit(1)).length > 0
      : false;
    const billDays = await tx
      .select({ billKind: transactions.billKind, amountPaise: transactions.amountPaise, txnAt: transactions.txnAt })
      .from(transactions)
      .where(and(eq(transactions.firmId, firmId), eq(transactions.clientId, doc.clientId), inArray(transactions.source, ['bill', 'kanakku']), or(isNull(transactions.documentId), ne(transactions.documentId, documentId)), notInArray(transactions.reviewState, ['rejected', 'duplicate'])));
    const day = (d: Date | null) => (d ? new Date(d.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10) : '');
    const sameDay = (e: DocumentEntry) => billDays.some((t) => (t.billKind ?? 'expense') === e.kind && t.amountPaise === e.amountPaise && day(t.txnAt) === day(e.txnAt));

    let entries = 0, duplicates = 0, review = 0, merged = 0;
    const clean: { billNo: string; partyName: string | null }[] = [];
    // A handwritten expense note whose lines name different heads becomes one entry per head.
    // What the Ledger knows each party to be (the client sells to it / buys from it): decides what a debit note means.
    const roles = await tx.selectDistinct({ party: transactions.partyName, kind: transactions.billKind }).from(transactions)
      .where(and(eq(transactions.firmId, firmId), eq(transactions.clientId, doc.clientId), isNotNull(transactions.partyName), notInArray(transactions.reviewState, ['rejected', 'duplicate']),
        sql`${transactions.billKind} in ('sale', 'purchase', 'expense', 'sale_return', 'purchase_return')`));
    // …and what the Books' party lists say (a creditor / debtor from the opening lists, before any bill of it arrives).
    const listed = await tx.execute(sql`select l.name as party, case when g.name = 'Sundry Creditors' then 'purchase' else 'sale' end as kind
      from de_ledgers l join de_groups g on g.id = l.group_id join de_companies c on c.id = l.company_id
      where c.client_id = ${doc.clientId} and l.deleted_at is null and g.name in ('Sundry Creditors', 'Sundry Debtors')`);
    for (const r of listed as unknown as { party: string; kind: string }[]) roles.push({ party: r.party, kind: r.kind as (typeof roles)[number]['kind'] });
    const partyRole = (name: string): 'customer' | 'supplier' | null => {
      const ks = new Set(roles.filter((r) => r.party && businessNameMatches(r.party, name)).map((r) => (r.kind === 'sale' || r.kind === 'sale_return' ? 'customer' : 'supplier')));
      return ks.size === 1 ? [...ks][0] as 'customer' | 'supplier' : null;
    };
    const made = toEnter.flatMap((raw) => splitByHead(documentEntry(raw, docType, client ?? { name: '' }, { receivedAt: doc.createdAt, partyRole }), raw));
    // The caption against what the file shows: one caption covers the whole file (its amount is the file's total).
    const fileTotal = made.reduce((n, e) => n + (e.amountPaise ?? 0), 0);
    const checked = new Map(made.map((e) => [e, said ? captionChecks(said.intent, { amountPaise: made.length === 1 ? e.amountPaise : fileTotal, direction: e.direction, parties: [e.partyName], billKind: e.kind, clientNames: [client?.name] }) : null]));
    for (const e of made) {
      const cap = checked.get(e) ?? null;
      if (cap?.flags.length) e.flags = [...e.flags, ...cap.flags];
      // The bill of a row a register already entered: that entry takes the bill (its details, its proof), never a second one.
      const listedRow = sheetRead ? null : await registerEntryOf(tx, firmId, doc.clientId, e);
      if (listedRow) {
        if (listedRow.reviewState !== 'approved' && !needsReview(e) && !e.handwritten) {
          await billRegisterRow(tx, firmId, listedRow, documentId, e, read.model);
          merged++;
        } else duplicates++;
        continue;
      }
      const same = inLedger.find((t) => sameInvoice(e, { ...t, partyGstin: (t.billTax as { partyGstin?: string | null } | null)?.partyGstin ?? null }));
      if (same || copyOfEntered) {
        duplicates++;
        continue;
      }
      if (e.handwritten && samePhoto) e.flags = [...e.flags, FLAGS.DUP_IMAGE_SIMILAR];
      if (sentOnWhatsApp && !e.flags.includes(FLAGS.DUP_IMAGE_SIMILAR)) e.flags = [...e.flags, FLAGS.DUP_IMAGE_SIMILAR];
      else if (e.handwritten && !e.billNo && sameDay(e)) e.flags = [...e.flags, FLAGS.POSSIBLE_SAME_PAYMENT];
      let toReview = needsReview(e);
      let candidates: string[] | null = null;
      // An expense bill for a payment already in the Ledger (WhatsApp screenshot, text, bank line) is that payment's
      // bill, not a second payment: the same rule as a bill sent on WhatsApp. Only a clear bill is merged on its own;
      // a handwritten or doubtful one that looks like a known payment goes to Review with the candidates.
      // A payment already in the Ledger that names this bill (a payment / cash list row, a bank line explained by one):
      // same bill number, amount and party is that payment's bill. A clear bill is merged into it, so the money moves
      // once and the bill gives it its head and GST; a handwritten or doubtful one goes to Review with it.
      // An invoice printed as paid in cash whose cash receipt / payment is already in the Ledger (a payment list row
      // naming it): the money is that entry. The invoice is booked on the party, and that entry settles it — cash once.
      if ((e.kind === 'sale' || e.kind === 'purchase') && e.payMode === 'cash' && payments.some((p) => samePaymentFor(e, p))) e.payMode = null;
      const paidBy = e.kind === 'expense' ? payments.find((p) => samePaymentFor(e, p)) : undefined;
      if (paidBy && !toReview && !e.handwritten) {
        await mergeBillInto(tx, firmId, paidBy.id, documentId, e);
        payments.splice(payments.indexOf(paidBy), 1);
        merged++;
        continue;
      }
      if (paidBy) {
        candidates = [paidBy.id];
        if (!e.flags.includes(FLAGS.POSSIBLE_SAME_PAYMENT)) e.flags = [...e.flags, FLAGS.POSSIBLE_SAME_PAYMENT];
        toReview = true;
      } else if (e.kind === 'expense' && e.amountPaise != null && e.txnAt) {
        const { decision } = await decideMerge(tx, firmId, { kind: 'bill', clientId: doc.clientId, amountPaise: e.amountPaise, direction: e.direction, txnAt: e.txnAt, merchant: e.partyName, billNo: e.billNo }, DEFAULT_TZ);
        if ((decision.action === 'attach' || decision.action === 'promote') && !toReview && !e.handwritten) {
          await mergeBillInto(tx, firmId, decision.entryId, documentId, e);
          merged++;
          continue;
        }
        if (decision.action === 'attach' || decision.action === 'promote' || decision.action === 'ambiguous') {
          candidates = decision.action === 'ambiguous' ? decision.candidateIds : [decision.entryId];
          if (!e.flags.includes(FLAGS.POSSIBLE_SAME_PAYMENT)) e.flags = [...e.flags, FLAGS.POSSIBLE_SAME_PAYMENT];
          toReview = true;
        }
      }
      // The sale / purchase was already typed in the WhatsApp group ("purchased materials 9000 from Vel on credit"):
      // this is its bill, not a second invoice.
      if (e.kind !== 'expense' && e.amountPaise != null && e.txnAt) {
        const { decision } = await decideMerge(tx, firmId, { kind: 'bill', clientId: doc.clientId, amountPaise: e.amountPaise, direction: e.direction, txnAt: e.txnAt, merchant: e.partyName, billNo: e.billNo, invoice: true, billKind: e.kind }, DEFAULT_TZ);
        if (decision.action === 'promote' && !toReview && !e.handwritten) {
          await billTypedInvoice(tx, firmId, decision.entryId, documentId, e);
          merged++;
          continue;
        }
        if (decision.action === 'promote' || decision.action === 'ambiguous') {
          candidates = decision.action === 'ambiguous' ? decision.candidateIds : [decision.entryId];
          if (!e.flags.includes(FLAGS.POSSIBLE_SAME_PAYMENT)) e.flags = [...e.flags, FLAGS.POSSIBLE_SAME_PAYMENT];
          toReview = true;
        }
      }
      const id = await insertEntry(
        tx,
        {
          firmId,
          clientId: doc.clientId,
          clientGroupId: null,
          captureId: null,
          documentId,
          source: 'bill',
          reviewState: toReview ? 'needs_review' : 'auto_approved',
          validationFlags: e.flags,
          amountPaise: e.amountPaise,
          txnAt: e.txnAt,
          txnStatus: 'success',
          direction: e.direction,
          payMode: e.payMode ?? 'unknown',
          partyName: e.partyName,
          billNo: e.billNo,
          narration: [e.description, `from ${doc.fileName}`].filter(Boolean).join(' · '),
          billKind: e.kind,
          billTax: billTaxOf(e),
          accountSource: 'auto',
          fieldConfidence: { amount: 1, txn_datetime: 1 },
          valueSources: e.sources,
          modelUsed: read.model,
          ...(cap || candidates ? { extractionRaw: { ...(cap ? captionRaw(cap) : {}), ...(candidates ? { candidates } : {}) } } : {}),
        },
        null,
      );
      inLedger.push({ id, billKind: e.kind, billNo: e.billNo, amountPaise: e.amountPaise, partyName: e.partyName, billTax: { partyGstin: e.partyGstin, taxablePaise: null, cgstPaise: null, sgstPaise: null, igstPaise: null }, source: 'bill', bankLineId: null, fromDoc: doc.docType });
      entries++;
      if (toReview) review++;
      else {
        if (e.billNo) clean.push({ billNo: e.billNo, partyName: e.partyName });
        // The cash book came first: its row for this bill is this bill paid in cash, not a second expense.
        await settleByCashBook(tx, firmId, doc.clientId, { id, amountPaise: e.amountPaise, txnAt: e.txnAt, partyName: e.partyName, direction: e.direction, billKind: e.kind, payMode: e.payMode ?? 'unknown', documentId });
      }
    }
    await tx.insert(auditLog).values({ firmId, actorUserId: null, action: 'document.entries', entity: 'client_document', entityId: documentId, meta: { entries, duplicates, review, merged, replaced: earlier.length, model: read.model } });
    return { entries, duplicates, review, merged, clean };
  });

  const linked = out.merged ? { matched: out.merged, ...(out.entries ? {} : { filed: 'matched' as const }) } : {};
  await save(plan ? { entries: out.entries, duplicates: out.duplicates, note: plan.note(out) + (cancelled.length ? `; ${cancelled.length} cancelled, not entered: ${cancelled.slice(0, 6).join(', ')}` : '') + (unread.length ? `; no amount found on some rows — column${unread.length > 1 ? 's' : ''} not understood: ${unread.join(', ')}` : '') + (sheetsSkipped.length ? `; sheet${sheetsSkipped.length > 1 ? 's' : ''} not read (another kind or layout): ${sheetsSkipped.join(', ')}` : ''), recon: plan.recon, ...(out.entries ? {} : { filed: 'reconciled' as const }), ...(out.merged ? { matched: out.merged } : {}) } : { entries: out.entries, duplicates: out.duplicates, ...linked });
  if (out.clean.length) await closeReplaced(firmId, doc, out.clean);
  await scheduleBooksSync(firmId, doc.clientId, 'document');
  logger.info({ firmId, documentId, ...out }, 'document: entered');
  return { state: 'entered', ...out };
}

/**
 * The bill fills in the payment entry it belongs to (what the payment did not know: party, bill no, GST, the document),
 * never overwriting what is there. The entry keeps its own source and proof; the audit log names the document.
 */
async function mergeBillInto(tx: Parameters<Parameters<typeof withFirm>[1]>[0], firmId: string, entryId: string, documentId: string, e: DocumentEntry) {
  const [t] = await tx.select().from(transactions).where(eq(transactions.id, entryId));
  if (!t) return;
  const set: Record<string, unknown> = {};
  if (!t.documentId) set.documentId = documentId;
  if (!t.partyName && e.partyName) set.partyName = e.partyName;
  if (!t.billNo && e.billNo) set.billNo = e.billNo;
  // The bill says what was bought ("Broadband plan", "AC service"): kept beside the bank's own text, so the expense head
  // is read from the bill, not lost under "UPI/…/KOVAINET".
  if (e.description && !(t.narration ?? '').includes(e.description)) set.narration = t.narration ? `${t.narration} · ${e.description}` : e.description;
  if (!t.billKind) set.billKind = 'expense';
  // A payment list marked it as a payment to the supplier; now that its bill is here it is that expense, paid: the
  // bill's head is booked (Dr expense / Cr cash or bank), not an amount left on the supplier.
  if (!t.billKind && (t.category === 'supplier' || t.category === 'supplier_advance')) set.category = null;
  if (!t.billTax && e.itcEvidence && (e.cgstPaise || e.sgstPaise || e.igstPaise)) set.billTax = { itc: true, partyGstin: e.partyGstin, taxablePaise: e.taxablePaise, cgstPaise: e.cgstPaise, sgstPaise: e.sgstPaise, igstPaise: e.igstPaise, ...(e.cessPaise ? { cessPaise: e.cessPaise } : {}) };
  if (Object.keys(set).length) await tx.update(transactions).set({ ...set, updatedAt: new Date() }).where(eq(transactions.id, entryId));
  await tx.insert(auditLog).values({ firmId, actorUserId: null, action: 'entry.proof_attach', entity: 'transaction', entityId: entryId, meta: { documentId, kind: 'bill', billNo: e.billNo, filled: Object.keys(set) } });
}

/** The GST details an entry carries; an expense only when its GST can be claimed. */
const billTaxOf = (e: DocumentEntry) => (e.kind === 'expense' && !(e.itcEvidence && (e.cgstPaise || e.sgstPaise || e.igstPaise)) ? null : { ...(e.kind === 'expense' ? { itc: true } : {}), partyGstin: e.partyGstin, taxablePaise: e.taxablePaise, cgstPaise: e.cgstPaise, sgstPaise: e.sgstPaise, igstPaise: e.igstPaise, ...(e.cessPaise ? { cessPaise: e.cessPaise } : {}), ...(e.roundOffPaise ? { roundOffPaise: e.roundOffPaise } : {}), ...(e.asset ? { asset: true, ...(e.description.trim() ? { assetName: e.description.trim().slice(0, 80) } : {}) } : {}), ...(e.reverseCharge ? { reverseCharge: true } : {}), ...(e.originalBillNo ? { originalBillNo: e.originalBillNo } : {}), ...(e.hsn ? { hsn: e.hsn } : {}) });

/** The bill of a register row: the row's entry becomes the bill's (goods or expense, GST, what was bought), still one entry. */
async function billRegisterRow(tx: Parameters<Parameters<typeof withFirm>[1]>[0], firmId: string, row: typeof transactions.$inferSelect, documentId: string, bill: DocumentEntry, modelUsed: string | undefined) {
  // The register said "capital goods": the bill names the asset, it does not undo that.
  const e = { ...bill, asset: bill.asset || (bill.kind === 'purchase' && !!(row.billTax as { asset?: boolean } | null)?.asset) };
  await tx.update(transactions).set({
    documentId, reviewState: 'auto_approved', validationFlags: e.flags, billKind: e.kind, billTax: billTaxOf(e), txnAt: e.txnAt, partyName: e.partyName ?? row.partyName, payMode: e.payMode ?? row.payMode,
    narration: [e.description, row.narration].filter(Boolean).join(' · ') || null, valueSources: e.sources, modelUsed: modelUsed ?? null, updatedAt: new Date(),
  }).where(eq(transactions.id, row.id));
  await tx.insert(auditLog).values({ firmId, actorUserId: null, action: 'entry.proof_attach', entity: 'transaction', entityId: row.id, meta: { documentId, kind: 'bill', billNo: e.billNo, from: 'register' } });
}

/** The bill of a sale / purchase typed as a message: the entry takes the bill's own figures, and stays one entry. */
async function billTypedInvoice(tx: Parameters<Parameters<typeof withFirm>[1]>[0], firmId: string, entryId: string, documentId: string, e: DocumentEntry) {
  await tx.update(transactions).set({
    documentId,
    source: 'bill',
    txnAt: e.txnAt,
    ...(e.billNo ? { billNo: e.billNo } : {}),
    ...(e.partyName ? { partyName: e.partyName } : {}),
    billTax: { partyGstin: e.partyGstin, taxablePaise: e.taxablePaise, cgstPaise: e.cgstPaise, sgstPaise: e.sgstPaise, igstPaise: e.igstPaise, ...(e.cessPaise ? { cessPaise: e.cessPaise } : {}), ...(e.reverseCharge ? { reverseCharge: true } : {}), ...(e.originalBillNo ? { originalBillNo: e.originalBillNo } : {}), ...(e.asset ? { asset: true, ...(e.description.trim() ? { assetName: e.description.trim().slice(0, 80) } : {}) } : {}) },
    valueSources: e.sources,
    updatedAt: new Date(),
  }).where(eq(transactions.id, entryId));
  await tx.insert(auditLog).values({ firmId, actorUserId: null, action: 'entry.proof_attach', entity: 'transaction', entityId: entryId, meta: { documentId, kind: 'bill', billNo: e.billNo } });
}

/**
 * A clear copy of a bill that is waiting in Recheck (blurred, cut off, stained): the earlier copy is closed as replaced —
 * found by the bill number its Recheck asked about, or by its held entry with the same bill number and party.
 * Only what is still waiting is touched; anything a person approved stays.
 */
async function closeReplaced(firmId: string, doc: typeof clientDocuments.$inferSelect, bills: { billNo: string; partyName: string | null }[]) {
  const norm = (v: string | null | undefined) => (v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const closed = await withFirm(firmId, async (tx) => {
    const others = await tx.select().from(clientDocuments).where(and(eq(clientDocuments.clientId, doc.clientId), ne(clientDocuments.id, doc.id)));
    const ids = new Set<string>();
    for (const b of bills) {
      const n = norm(b.billNo);
      if (n.length < 3) continue;
      for (const o of others) if (o.status === 'cant_read' && norm(o.reason).includes(n)) ids.add(o.id);
      const held = await tx.select({ documentId: transactions.documentId, partyName: transactions.partyName, flags: transactions.validationFlags }).from(transactions)
        .where(and(eq(transactions.clientId, doc.clientId), eq(transactions.reviewState, 'needs_review'), isNotNull(transactions.documentId), ne(transactions.documentId, doc.id), sql`regexp_replace(upper(coalesce(${transactions.billNo}, '')), '[^A-Z0-9]', '', 'g') = ${n}`));
      for (const h of held) {
        const unreadable = (h.flags ?? []).some((f) => /UNREADABLE|BILL_TOTAL_MISSING|LOW_CONFIDENCE|BLUR/.test(f));
        const sameParty = !b.partyName || !h.partyName || norm(h.partyName).slice(0, 6) === norm(b.partyName).slice(0, 6);
        if (unreadable && sameParty && h.documentId) ids.add(h.documentId);
      }
    }
    for (const id of ids) {
      await tx.update(transactions).set({ reviewState: 'rejected', remarks: `Replaced by the clear copy ${doc.fileName}`, reviewedBy: ENTRY_ACTOR, reviewedAt: new Date() })
        .where(and(eq(transactions.documentId, id), notInArray(transactions.reviewState, ['approved', 'rejected', 'duplicate'])));
      await tx.update(clientDocuments).set({ status: 'sorted', reason: null, result: { note: `Replaced by the clear copy ${doc.fileName}`, filed: 'reference' } }).where(eq(clientDocuments.id, id));
      await tx.insert(auditLog).values({ firmId, actorUserId: null, action: 'document.replaced', entity: 'client_document', entityId: id, meta: { by: doc.id } });
    }
    return [...ids];
  });
  for (const id of closed) await publish(firmId, { type: 'document', clientId: doc.clientId, documentId: id, status: 'sorted' });
}

/**
 * Opening balances: a previous-year trial balance / balance sheet / opening-balance sheet, or a debtors / creditors
 * list, sets the ledgers' openings in the client's Books (data-entry/server/autoOpenings.ts). Read from Excel / CSV;
 * an unbalanced or unclear file is held with the exact reason and nothing changes. Safe to run again.
 */
type OpeningKind = 'trial_balance' | 'debtors' | 'creditors';
const OPENING_KIND: Record<string, OpeningKind | undefined> = {
  trial_balance: 'trial_balance', balance_sheet: 'trial_balance', opening_balances: 'trial_balance',
  debtors_outstanding: 'debtors', creditors_outstanding: 'creditors',
};
interface AutoOpenings {
  fileOpeningBalances(firmId: string, clientId: string, clientName: string, sheets: { rows: string[][] }[], kind: OpeningKind, asOfHint?: string | null, opening?: boolean, documentId?: string | null):
    Promise<{ state: 'set' | 'held' | 'reconciled' | 'reference'; ledgers: number; totalPaise: number; note: string; recon?: { rows: number; matched: number; missing: string[]; mismatched: string[] };
      rows?: { ledger: string; paise: number; type: 'dr' | 'cr' }[]; balances?: NonNullable<typeof clientDocuments.$inferSelect['result']>['balances'] }>;
}
const OPENINGS_MODULE = '@ledgerlens/modules/data-entry/server/autoOpenings';

/** "Debtors list 30-09-2026.xlsx", "creditors_30nov.csv" (with the year from today) → YYYY-MM-DD. */
export function asOfFromName(name: string, today = new Date()): string | null {
  const n = name.toLowerCase();
  let m = n.match(/(?:^|[^0-9])(\d{1,2})[-._](\d{1,2})[-._](20\d{2})(?![0-9])/);
  if (m) return `${m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
  m = n.match(/(?:^|[^0-9])(\d{1,2})[\s_-]?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[\s_-]?(20\d{2})?/);
  if (!m) return null;
  const mo = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(m[2]!) + 1;
  const y = m[3] ?? String(today.getFullYear());
  return `${y}-${String(mo).padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
}

const PAYROLL_MODULE = '@ledgerlens/modules/data-entry/server/autoPayroll';
interface AutoPayroll { filePayroll(firmId: string, clientId: string, clientName: string, sheets: { name: string; rows: string[][] }[], fileName: string): Promise<{ state: 'posted' | 'held'; note: string }> }

/** A salary file (Excel / CSV): the month's payroll in the client's Books (data-entry/server/autoPayroll.ts). */
async function filePayrollDoc(firmId: string, doc: typeof clientDocuments.$inferSelect): Promise<EnterOutcome> {
  const save = async (result: NonNullable<typeof doc.result>) => {
    await withFirm(firmId, (tx) => tx.update(clientDocuments).set({ result }).where(eq(clientDocuments.id, doc.id)));
    await publish(firmId, { type: 'document', clientId: doc.clientId, documentId: doc.id, status: 'sorted' });
  };
  const mime = mimeOf(doc.fileName, doc.mime);
  const [client] = await withFirm(firmId, (tx) => tx.select({ name: clients.name }).from(clients).where(eq(clients.id, doc.clientId)));
  let sheets: { name: string; rows: string[][] }[];
  if (/spreadsheet|excel|csv|text\/plain/.test(mime) || /\.(xlsx|xls|csv)$/i.test(doc.fileName)) {
    sheets = await readSheets(await getObject(doc.fileKey), doc.fileName);
  } else {
    // A salary sheet as PDF / photo: its table is copied cell by cell, then goes through the same Payroll reader as a
    // spreadsheet. A handwritten sheet waits for a person (Review); amounts that cannot be read are asked again (Recheck).
    const got = await readFacts(firmId, doc, 'salary', {});
    if (typeof got === 'string') { await save({ note: got, held: true }); return { state: 'skipped', note: got }; }
    const f = got.facts;
    if (f.handwritten) {
      const note = 'Review: a handwritten salary sheet — a person checks it against the image before payroll is posted';
      await save({ note, held: true });
      return { state: 'skipped', note };
    }
    if (f.unreadable.length) {
      const note = `Recheck: the amounts of ${f.unreadable.slice(0, 5).join(', ')} cannot be read — send a clearer copy. Nothing was posted`;
      await save({ note, held: true });
      return { state: 'skipped', note };
    }
    if (!f.header.length || !f.rows.length) {
      const note = 'No salary table was found on this document: nothing was posted';
      await save({ note, held: true });
      return { state: 'skipped', note };
    }
    sheets = [{ name: 'Salary', rows: [[f.title], f.header, ...f.rows.map((r) => r.cells)] }];
  }
  const mod = (await import(PAYROLL_MODULE)) as AutoPayroll;
  const out = await mod.filePayroll(firmId, doc.clientId, client?.name ?? '', sheets, doc.fileName);
  await save(out.state === 'posted' ? { note: out.note } : { note: out.note, held: true });
  return { state: out.state === 'posted' ? 'entered' : 'skipped', note: out.note };
}

async function fileOpenings(firmId: string, doc: typeof clientDocuments.$inferSelect, kind: OpeningKind): Promise<EnterOutcome> {
  const save = async (result: NonNullable<typeof doc.result>) => {
    await withFirm(firmId, (tx) => tx.update(clientDocuments).set({ result }).where(eq(clientDocuments.id, doc.id)));
    await publish(firmId, { type: 'document', clientId: doc.clientId, documentId: doc.id, status: 'sorted' });
  };
  if (doc.result?.opening) return { state: 'skipped', note: 'already set' };
  const mime = mimeOf(doc.fileName, doc.mime);
  const [client] = await withFirm(firmId, (tx) => tx.select({ name: clients.name, gstin: clients.gstin }).from(clients).where(eq(clients.id, doc.clientId)));
  let sheets: { rows: string[][] }[];
  let hint = asOfFromName(doc.fileName);
  if (/spreadsheet|excel|csv|text\/plain/.test(mime) || /\.(xlsx|csv)$/i.test(doc.fileName)) sheets = await readSheets(await getObject(doc.fileKey), doc.fileName);
  else if (READABLE.test(mime)) {
    // A PDF / photo: the AI copies each balance as printed; the same checks then run as for a sheet.
    const fx = await factsFor(firmId);
    if (!fx) { const note = 'No AI key (Settings → API keys): this balance list was not read'; await save({ note, held: true }); return { state: 'skipped', note }; }
    const got = await readOnce({ firmId, clientId: doc.clientId, sha256: doc.sha256, kind: 'facts:balances' }, async () => fx.read('balances', { file: await getObject(doc.fileKey), mime }, client ?? null));
    if (got.costMicroUsd) await withFirm(firmId, (tx) => bumpUsage(tx, firmId, { sonnet: 1, costMicroUsd: got.costMicroUsd }, { documentId: doc.id }));
    // "as at 31st March 2026": the day is the same without its "st"; not printed in the table, the paper's own one day.
    hint = isoOf(got.facts.as_of.replace(/\b(\d{1,2})(st|nd|rd|th)\b/gi, '$1')) ?? hint ?? oneDay(doc.period);
    sheets = [{ rows: [['Particulars', 'Group', 'Debit', 'Credit'], ...got.facts.rows.map((r) => [r.ledger, r.group, r.debit, r.credit])] }];
  } else {
    const note = 'Balances are read from Excel / CSV, PDF or a photo: upload it in one of those';
    await save({ note, held: true });
    return { state: 'skipped', note };
  }
  const mod = (await import(OPENINGS_MODULE)) as AutoOpenings;
  const out = await mod.fileOpeningBalances(firmId, doc.clientId, client?.name ?? '', sheets, kind, hint, /\bopening/i.test(doc.fileName) || doc.docType === 'opening_balances', doc.id);
  const kept = out.balances ? { balances: out.balances } : {};
  await save(out.state === 'set' ? { opening: { ledgers: out.ledgers, totalPaise: out.totalPaise, rows: out.rows }, note: out.note, ...kept }
    : out.state === 'reconciled' ? { note: out.note, filed: 'reconciled', ...(out.recon ? { recon: out.recon } : {}), ...kept }
    : out.state === 'reference' ? { note: out.note, filed: 'reference' as const, ...kept }
    : { note: out.note, held: true, ...kept });
  if (out.state === 'set') {
    // Undated opening lists that waited for these dated openings are used now.
    const waiting = await withFirm(firmId, (tx) => tx.select({ id: clientDocuments.id }).from(clientDocuments)
      // …and previous-year balances held for being before the books begin become reference papers.
      .where(and(eq(clientDocuments.clientId, doc.clientId), ne(clientDocuments.id, doc.id), sql`((${clientDocuments.result} ->> 'note') like 'This list has no date:%' or (${clientDocuments.result} ->> 'note') like 'These balances are as on %, before the books begin%')`)));
    for (const w of waiting) {
      await withFirm(firmId, (tx) => tx.update(clientDocuments).set({ result: null }).where(eq(clientDocuments.id, w.id)));
      await enqueue('document-sort', { firmId, documentId: w.id, enter: true }, { jobId: `doc-${w.id}-opening-${Date.now()}` });
    }
  }
  await withFirm(firmId, (tx) => tx.insert(auditLog).values({ firmId, actorUserId: null, action: `document.opening_${out.state}`, entity: 'client_document', entityId: doc.id, meta: { kind, ledgers: out.ledgers } }));
  logger.info({ firmId, documentId: doc.id, kind, state: out.state }, 'document: opening balances');
  return { state: out.state === 'set' ? 'entered' : 'skipped', note: out.note };
}

/**
 * A bank statement document goes to the existing Bank statements reader (once): its lines are read, matched with the
 * WhatsApp proofs, and the rest become entries (statement-entries.ts). Lines already read from another copy of the
 * same statement are not added again (line hash).
 */
async function fileStatement(firmId: string, doc: typeof clientDocuments.$inferSelect): Promise<EnterOutcome> {
  if (doc.statementId) return { state: 'skipped', note: 'already filed' };
  const statementId = randomUUID();
  const fileName = doc.fileName.replace(/[^\w.-]/g, '_');
  const fileKey = keys.statement(firmId, statementId, fileName);
  await putObject(fileKey, await getObject(doc.fileKey), doc.mime ?? 'application/octet-stream');
  await withFirm(firmId, async (tx) => {
    await tx.insert(bankStatements).values({ id: statementId, firmId, clientId: doc.clientId, bankName: doc.party || 'Unknown bank', fileKey, fileName: doc.fileName, source: 'upload', parseStatus: 'queued', uploadedBy: doc.uploadedBy });
    await tx.update(clientDocuments).set({ statementId, result: null }).where(eq(clientDocuments.id, doc.id));
    await tx.insert(auditLog).values({ firmId, actorUserId: null, action: 'document.statement', entity: 'client_document', entityId: doc.id, meta: { statementId } });
  });
  await enqueue('statement-intake', { firmId, statementId }, { jobId: `stmt-${statementId}`, ...RETRY });
  await publish(firmId, { type: 'document', clientId: doc.clientId, documentId: doc.id, status: 'sorted' });
  return { state: 'entered', note: 'filed as a bank statement' };
}
