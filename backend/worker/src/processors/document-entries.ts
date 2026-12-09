/**
 * Client Documents → Ledger. A sorted invoice / bill / note document is read invoice by invoice (a PDF may hold many);
 * each one becomes a Ledger entry by the fixed rules of core/document-entries (side, kind, GST, checks). The same
 * invoice already in the Ledger (from WhatsApp, an earlier upload…) is not entered again. Entries with a problem wait
 * in Review; the rest go to Books through the usual automatic sync. The document only shows "in Books" once every
 * entry's voucher has posted (see the documents list).
 */
import { AnthropicInvoiceExtractor, MockInvoiceExtractor, type InvoiceExtractor } from '@ledgerlens/core/invoice-extractor';
import { documentEntry, ENTRY_DOC_TYPES, needsReview, sameInvoice, splitByHead, type DocumentEntry } from '@ledgerlens/core/document-entries';
import { FLAGS } from '@ledgerlens/core/validate';
import { docPurpose, type DocType } from '@ledgerlens/core/document-types';
import { docTypeLabel } from '@ledgerlens/core/documents';
import { isoOf } from '@ledgerlens/core/doc-facts';
import { factsFor } from './doc-facts-reader';
import { fileChallan, fileGst, fileLoan, filePartyStatement, fileAssetsDoc, fileOrder, fileReference, fileTds, registerPlan } from './doc-matching';
import { randomUUID } from 'node:crypto';
import { and, auditLog, bankStatements, captures, clientDocuments, clients, eq, isNotNull, isNull, ne, notInArray, or, sql, transactions, withFirm } from '@ledgerlens/db';
import { bumpUsage, enqueue, firmKeys, getObject, insertEntry, keys, logger, publish, putObject, RETRY, scheduleBooksSync } from '@ledgerlens/server';
import { mimeOf } from './documents';
import { fileCashBook } from './cash-book';
import { fileClarifications } from './clarifications';
import { fileRecords, RECORD_KINDS, type RecordsKind } from './payment-records';
import { readSheets } from '@ledgerlens/core';
import { registerInvoices } from '@ledgerlens/core/register-invoices';
import { readOnce } from './read-once';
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
  const register = REGISTER[doc.docType];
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
  let sheetRead: { invoices: InvoiceRaw[]; costMicroUsd?: number; model?: string } | null = null;
  if (sheet) {
    const side = register?.side ?? (doc.docType === 'sales_invoice' || doc.docType === 'credit_note' ? 'sales' : 'purchase');
    const file = await getObject(doc.fileKey);
    const sheets = await readSheets(file, doc.fileName);
    const got = sheets.map((sh) => registerInvoices(sh.rows, side, clientRow ?? { name: '' })).find((r) => r.invoices.length);
    if (!got) {
      const note = `The register's columns were not found: it needs ${registerInvoices([], side, { name: '' }).missing[0]}`;
      await save({ note });
      return { state: 'skipped', note };
    }
    sheetRead = { invoices: got.invoices, costMicroUsd: 0, model: 'register (no AI)' };
  }
  let read: { invoices: InvoiceRaw[]; costMicroUsd?: number; model?: string };
  let client = clientRow;
  if (sheetRead) read = sheetRead;
  else {
    const extractor = deps.extractor ?? (await extractorFor(firmId));
    if (!extractor) {
      const note = 'No AI key (Settings → API keys): invoices not read';
      await save({ note });
      return { state: 'skipped', note };
    }

    [client] = await withFirm(firmId, (tx) => tx.select({ name: clients.name, gstin: clients.gstin }).from(clients).where(eq(clients.id, doc.clientId)));
    try {
      // The invoices of a file are read once: a retry or re-run of this step reuses the saved read.
      read = await readOnce({ firmId, clientId: doc.clientId, sha256: doc.sha256, kind: 'invoices' }, async () => extractor.extract({ file: await getObject(doc.fileKey), mime }));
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
  // Recheck: printed invoices with illegible parts — the document says exactly which parts need a clearer copy.
  const illegible = read.invoices
    .filter((r) => !r.handwritten && (r.unreadable ?? []).length)
    .map((r) => `${r.invoice_no || 'an invoice'}: ${(r.unreadable ?? []).join(', ')}`);
  if (illegible.length) {
    await withFirm(firmId, (tx) => tx.update(clientDocuments).set({ reason: `Send a clearer copy of — ${illegible.join('; ')}` }).where(eq(clientDocuments.id, documentId)));
  }
  if (read.costMicroUsd) await withFirm(firmId, (tx) => bumpUsage(tx, firmId, { sonnet: 1, costMicroUsd: read.costMicroUsd }));
  if (!read.invoices.length) {
    const note = 'No invoice found on this file';
    await save({ note });
    return { state: 'entered', entries: 0, note };
  }

  // A register: rows already in the Ledger are only checked; rows with no invoice in the Ledger are entered from it.
  let toEnter = read.invoices;
  let plan: Awaited<ReturnType<typeof registerPlan>> | null = null;
  if (register) {
    plan = await registerPlan(firmId, doc, read.invoices, register.side);
    toEnter = plan.enter;
  }
  const docType = (register?.as ?? doc.docType) as DocType;
  const out = await withFirm(firmId, async (tx) => {
    // Entries made from an earlier read of this document go first (not ones a person has approved since).
    const earlier = await tx
      .update(transactions)
      .set({ reviewState: 'rejected', remarks: 'Replaced: the document was read again', reviewedBy: ENTRY_ACTOR, reviewedAt: new Date() })
      .where(and(eq(transactions.firmId, firmId), eq(transactions.documentId, documentId), notInArray(transactions.reviewState, ['approved', 'rejected', 'duplicate'])))
      .returning({ id: transactions.id });
    const inLedger = await tx
      .select({ id: transactions.id, billKind: transactions.billKind, billNo: transactions.billNo, amountPaise: transactions.amountPaise, partyName: transactions.partyName, billTax: transactions.billTax })
      .from(transactions)
      .where(and(eq(transactions.firmId, firmId), eq(transactions.clientId, doc.clientId), isNotNull(transactions.billNo), notInArray(transactions.reviewState, ['rejected', 'duplicate'])));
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
    const billDays = await tx
      .select({ billKind: transactions.billKind, amountPaise: transactions.amountPaise, txnAt: transactions.txnAt })
      .from(transactions)
      .where(and(eq(transactions.firmId, firmId), eq(transactions.clientId, doc.clientId), eq(transactions.source, 'bill'), or(isNull(transactions.documentId), ne(transactions.documentId, documentId)), notInArray(transactions.reviewState, ['rejected', 'duplicate'])));
    const day = (d: Date | null) => (d ? new Date(d.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10) : '');
    const sameDay = (e: DocumentEntry) => billDays.some((t) => (t.billKind ?? 'expense') === e.kind && t.amountPaise === e.amountPaise && day(t.txnAt) === day(e.txnAt));

    let entries = 0, duplicates = 0, review = 0;
    const clean: { billNo: string; partyName: string | null }[] = [];
    // A handwritten expense note whose lines name different heads becomes one entry per head.
    const made = toEnter.flatMap((raw) => splitByHead(documentEntry(raw, docType, client ?? { name: '' }, { receivedAt: doc.createdAt }), raw));
    for (const e of made) {
      const same = inLedger.find((t) => sameInvoice(e, { ...t, partyGstin: (t.billTax as { partyGstin?: string | null } | null)?.partyGstin ?? null }));
      if (same) {
        duplicates++;
        continue;
      }
      if (e.handwritten && samePhoto) e.flags = [...e.flags, FLAGS.DUP_IMAGE_SIMILAR];
      if (sentOnWhatsApp && !e.flags.includes(FLAGS.DUP_IMAGE_SIMILAR)) e.flags = [...e.flags, FLAGS.DUP_IMAGE_SIMILAR];
      else if (e.handwritten && !e.billNo && sameDay(e)) e.flags = [...e.flags, FLAGS.POSSIBLE_SAME_PAYMENT];
      const toReview = needsReview(e);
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
          billTax: e.kind === 'expense' ? null : { partyGstin: e.partyGstin, taxablePaise: e.taxablePaise, cgstPaise: e.cgstPaise, sgstPaise: e.sgstPaise, igstPaise: e.igstPaise, ...(e.cessPaise ? { cessPaise: e.cessPaise } : {}), ...(e.asset ? { asset: true } : {}), ...(e.reverseCharge ? { reverseCharge: true } : {}) },
          accountSource: 'auto',
          fieldConfidence: { amount: 1, txn_datetime: 1 },
          valueSources: e.sources,
          modelUsed: read.model,
        },
        null,
      );
      inLedger.push({ id, billKind: e.kind, billNo: e.billNo, amountPaise: e.amountPaise, partyName: e.partyName, billTax: { partyGstin: e.partyGstin, taxablePaise: null, cgstPaise: null, sgstPaise: null, igstPaise: null } });
      entries++;
      if (toReview) review++;
      else if (e.billNo) clean.push({ billNo: e.billNo, partyName: e.partyName });
    }
    await tx.insert(auditLog).values({ firmId, actorUserId: null, action: 'document.entries', entity: 'client_document', entityId: documentId, meta: { entries, duplicates, review, replaced: earlier.length, model: read.model } });
    return { entries, duplicates, review, clean };
  });

  await save(plan ? { entries: out.entries, duplicates: out.duplicates, note: plan.note, recon: plan.recon, ...(out.entries ? {} : { filed: 'reconciled' as const }) } : { entries: out.entries, duplicates: out.duplicates });
  if (out.clean.length) await closeReplaced(firmId, doc, out.clean);
  await scheduleBooksSync(firmId, doc.clientId, 'document');
  logger.info({ firmId, documentId, ...out }, 'document: entered');
  return { state: 'entered', ...out };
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
  fileOpeningBalances(firmId: string, clientId: string, clientName: string, sheets: { rows: string[][] }[], kind: OpeningKind, asOfHint?: string | null, opening?: boolean):
    Promise<{ state: 'set' | 'held' | 'reconciled'; ledgers: number; totalPaise: number; note: string; recon?: { rows: number; matched: number; missing: string[]; mismatched: string[] } }>;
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
  if (!(/spreadsheet|excel|csv|text\/plain/.test(mime) || /\.(xlsx|xls|csv)$/i.test(doc.fileName))) {
    const note = 'Salary / payroll is read from Excel or CSV (salary register, structure, attendance): this file is kept as a supporting document';
    await save({ note, filed: 'reference' });
    return { state: 'skipped', note };
  }
  const [client] = await withFirm(firmId, (tx) => tx.select({ name: clients.name }).from(clients).where(eq(clients.id, doc.clientId)));
  const sheets = await readSheets(await getObject(doc.fileKey), doc.fileName);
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
    const got = await fx.read('balances', { file: await getObject(doc.fileKey), mime }, client ?? null);
    if (got.costMicroUsd) await withFirm(firmId, (tx) => bumpUsage(tx, firmId, { sonnet: 1, costMicroUsd: got.costMicroUsd }));
    hint = isoOf(got.facts.as_of) ?? hint;
    sheets = [{ rows: [['Particulars', 'Group', 'Debit', 'Credit'], ...got.facts.rows.map((r) => [r.ledger, r.group, r.debit, r.credit])] }];
  } else {
    const note = 'Balances are read from Excel / CSV, PDF or a photo: upload it in one of those';
    await save({ note, held: true });
    return { state: 'skipped', note };
  }
  const mod = (await import(OPENINGS_MODULE)) as AutoOpenings;
  const out = await mod.fileOpeningBalances(firmId, doc.clientId, client?.name ?? '', sheets, kind, hint, /\bopening/i.test(doc.fileName) || doc.docType === 'opening_balances');
  await save(out.state === 'set' ? { opening: { ledgers: out.ledgers, totalPaise: out.totalPaise }, note: out.note }
    : out.state === 'reconciled' ? { note: out.note, filed: 'reconciled', recon: out.recon }
    : { note: out.note, held: true });
  if (out.state === 'set') {
    // Undated opening lists that waited for these dated openings are used now.
    const waiting = await withFirm(firmId, (tx) => tx.select({ id: clientDocuments.id }).from(clientDocuments)
      .where(and(eq(clientDocuments.clientId, doc.clientId), ne(clientDocuments.id, doc.id), sql`(${clientDocuments.result} ->> 'note') like 'This list has no date:%'`)));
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
