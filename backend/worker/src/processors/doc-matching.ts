/**
 * Client Documents that never create invoices of their own: they are matched or reconciled with what the Ledger
 * already holds, and say exactly what agrees, what is missing and what differs.
 *
 * - Sales / purchase registers, GSTR-1 / GSTR-2B rows, TDS papers, statements of account → reconciled with the
 *   invoices in the Ledger (no entries). GSTR-3B → its totals compared with the period's invoices.
 * - Tax challans → the bank payment line is found and posted to GST / TDS payable or advance tax (no new entry).
 * - Loan papers → the disbursal and each EMI bank line are split by the lender's own figures (principal, interest,
 *   fee, GST on the fee). Nothing is guessed from the bank line alone.
 * - A payment / challan / EMI whose bank statement has not arrived waits ("pending") and is matched again when it
 *   arrives (recheckPending, run after each statement is read).
 * - Orders, agreements, asset registers, salary sheets… → kept as supporting documents.
 */
import { readSheets } from '@ledgerlens/core';
import { businessNameMatches } from '@ledgerlens/core/extraction/bill';
import { isoOf, money, type FactsExtractor, type FactsInput, type FactsKind, type FactsRaw, type FactsResult } from '@ledgerlens/core/doc-facts';
import { invoiceDate, type InvoiceRaw } from '@ledgerlens/core/invoice-rows';
import { parseAssetSheet } from '@ledgerlens/core/asset-sheet';
import { gstReturnOwner, parseGstJson, sameBusiness } from '@ledgerlens/core/gst-json';
import { and, auditLog, isNull, or, bankStatements, clientDocuments, clients, eq, sql, transactions, withFirm, type DocumentResult, type Gst2bResult } from '@ledgerlens/db';
import { bumpUsage, getObject, lockClient, logger, publish, scheduleBooksSync, STATEMENT_ACTOR } from '@ledgerlens/server';
import { mimeOf } from './documents';
import { readOnce } from './read-once';
import { booksSync } from './books-sync';
import { gstr1Totals, rentTdsOnChallan, reverseChargeLines, type ReturnReverseCharge } from './return-text';
import { pdfTextRows } from '@ledgerlens/core/statement-pdf';
import { settleBillSides, settleOpeningLiabilities } from './evidence';
import { factsFor } from './doc-facts-reader';

type Doc = typeof clientDocuments.$inferSelect;
const DAY = 86_400_000;
const rs = (p: number) => `₹${(p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`;
const normNo = (s: string | null | undefined) => (s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^0+/, '');
const at = (iso: string) => new Date(`${iso}T12:00:00+05:30`);
const isoDay = (d: Date) => new Date(d.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10);

export interface MatchOutcome { state: 'entered' | 'skipped'; note: string }

async function save(firmId: string, doc: Doc, result: DocumentResult) {
  await withFirm(firmId, (tx) => tx.update(clientDocuments).set({ result }).where(eq(clientDocuments.id, doc.id)));
  await publish(firmId, { type: 'document', clientId: doc.clientId, documentId: doc.id, status: 'sorted' });
}

/** Supporting documents: kept with the client, no entry and nothing to match. */
export async function fileReference(firmId: string, doc: Doc, what: string): Promise<MatchOutcome> {
  const note = doc.docType === 'other'
    ? `Not a bookkeeping document (none of the known kinds)${doc.party ? ` — from ${doc.party}` : ''}: kept with the client's documents, no accounting entry. Change its type if it should post`
    : `${what}: kept as a supporting document — no accounting entry is made from it`;
  await save(firmId, doc, { note, filed: 'reference' });
  return { state: 'entered', note };
}

/**
 * A purchase / sales order: read once (its number, party and lines, as printed) and kept with the document, so Books
 * can convert it into invoices (Books → Purchase / Sales → Orders). It never posts: no entry, no outstanding, no GST.
 */
export async function fileOrder(firmId: string, doc: Doc, deps: { facts?: FactsExtractor } = {}): Promise<MatchOutcome> {
  const what = doc.docType === 'sales_order' ? 'Sales order' : 'Purchase order';
  const got = await readFacts(firmId, doc, 'order', deps);
  if (typeof got === 'string') {
    // Not read (no AI key, a file type that is not read): still kept as the supporting document it is.
    const note = `${what}: kept as a supporting document — no accounting entry is made from it. Its lines were not read (${got}), so Books cannot convert it yet`;
    await save(firmId, doc, { note, filed: 'reference' });
    return { state: 'entered', note };
  }
  const o = got.facts;
  const lines = o.lines.filter((l) => l.description.trim() || money(l.amount));
  if (!lines.length) {
    const note = `${what}${o.order_no ? ` ${o.order_no}` : ''}: kept as a supporting document — no accounting entry is made from it. No order lines could be read from it, so Books cannot convert it yet`;
    await save(firmId, doc, { note, filed: 'reference' });
    return { state: 'entered', note };
  }
  const note = `${what}${o.order_no ? ` ${o.order_no}` : ''}${o.party ? ` — ${o.party}` : ''}: ${lines.length} line(s)${o.total ? `, total ${o.total}` : ''}. Kept as a supporting document — no accounting entry; convert it into an invoice in Books → ${doc.docType === 'sales_order' ? 'Sales' : 'Purchase'} → Orders`;
  await save(firmId, doc, { note, filed: 'reference', order: { ...o, form: doc.docType === 'sales_order' ? 'sales_order' : 'purchase_order', lines } });
  return { state: 'entered', note };
}

/** Reads a document's facts: a spreadsheet as text, a PDF / photo as the file. */
export async function readFacts<K extends FactsKind>(firmId: string, doc: Doc, kind: K, deps: { facts?: FactsExtractor }): Promise<FactsResult<K> | string> {
  const mime = mimeOf(doc.fileName, doc.mime);
  // A GST portal JSON (GSTR-1 / GSTR-2B) is read field by field from the file itself: no AI, nothing guessed.
  if (kind === 'gst' && (/json/.test(mime) || /\.json$/i.test(doc.fileName))) {
    const facts = parseGstJson((await getObject(doc.fileKey)).toString('utf8'));
    return facts ? ({ kind, facts, model: 'gst-portal-json', costMicroUsd: 0 } as unknown as FactsResult<K>) : 'This JSON is not a GSTR-1 or GSTR-2B file from the GST portal: it was not read';
  }
  const sheet = /spreadsheet|excel|csv|text\/plain/.test(mime) || /\.(xlsx|csv)$/i.test(doc.fileName);
  // An asset register with its own named columns is read from the spreadsheet itself: no AI, nothing guessed.
  if (kind === 'assets' && sheet) {
    const facts = parseAssetSheet(await readSheets(await getObject(doc.fileKey), doc.fileName));
    if (facts) return { kind, facts, model: 'asset-sheet', costMicroUsd: 0 } as unknown as FactsResult<K>;
  }
  const fx = deps.facts ?? (await factsFor(firmId));
  if (!fx) return 'No AI key (Settings → API keys): this document was not read';
  if (!sheet && !/^(application\/pdf|image\/(jpeg|png|webp|gif))$/.test(mime)) return 'This file type cannot be read: upload it as PDF, a photo, Excel or CSV';
  // Read once: re-matching after every bank statement, a retry or a restart reuses the saved read.
  const got = await readOnce({ firmId, clientId: doc.clientId, sha256: doc.sha256, kind: `facts:${kind}` }, async () => {
    const file = await getObject(doc.fileKey);
    const input: FactsInput = sheet
      ? { text: (await readSheets(file, doc.fileName)).map((s) => `## Sheet: ${s.name}\n${s.rows.map((r) => r.join(' | ')).join('\n')}`).join('\n\n'), fileName: doc.fileName }
      : { file, mime };
    const [client] = await withFirm(firmId, (tx) => tx.select({ name: clients.name, gstin: clients.gstin }).from(clients).where(eq(clients.id, doc.clientId)));
    return fx.read(kind, input, client ?? null);
  });
  if (got.costMicroUsd) await withFirm(firmId, (tx) => bumpUsage(tx, firmId, { sonnet: 1, costMicroUsd: got.costMicroUsd }, { documentId: doc.id }));
  return got;
}

// ── invoice reconciliation ───────────────────────────────────────────────
export interface InvRow { no: string; party: string; gstin: string; date: string | null; totalPaise: number | null; taxablePaise: number | null }
interface LedgerBill { reviewState?: string | null; id: string; documentId?: string | null; billKind: string | null; billNo: string | null; amountPaise: number | null; partyName: string | null; narration?: string | null; reviewedBy?: string | null; reviewedAt?: Date | null; txnAt: Date | null; billTax: { partyGstin?: string | null; taxablePaise?: number | null } | null }

/** Each row against the Ledger's invoices of that side; within the rows' dates, Ledger invoices not on the list are "extra". */
export function reconcileRows(rows: InvRow[], kinds: string[], bills: LedgerBill[], opts: { extra?: boolean } = {}) {
  const pool = bills.filter((b) => kinds.includes(b.billKind ?? ''));
  const used = new Set<string>();
  const missing: string[] = [], mismatched: string[] = [];
  /** index of each row not found in the Ledger (a register enters these) */
  const missingIdx: number[] = [];
  /** each row's outcome, in order, with the amount the Ledger has for it */
  const each: { state: 'agrees' | 'differs' | 'missing'; ledgerPaise: number | null }[] = [];
  let matched = 0;
  for (const [i, r] of rows.entries()) {
    const label = `${r.no || '(no number)'}${r.party ? ` ${r.party}` : ''}`;
    const hits = pool.filter((b) => !used.has(b.id) && normNo(b.billNo) && normNo(b.billNo) === normNo(r.no)
      && (!r.gstin || !b.billTax?.partyGstin || r.gstin.toUpperCase() === b.billTax.partyGstin.toUpperCase())
      && (!r.party || !b.partyName || businessNameMatches(b.partyName, r.party) || !!(r.gstin && b.billTax?.partyGstin)));
    const hit = hits[0];
    if (!hit) { missing.push(label); missingIdx.push(i); each.push({ state: 'missing', ledgerPaise: null }); continue; }
    used.add(hit.id);
    const off = r.totalPaise != null && hit.amountPaise != null ? Math.abs(r.totalPaise - hit.amountPaise)
      : r.taxablePaise != null && hit.billTax?.taxablePaise != null ? Math.abs(r.taxablePaise - hit.billTax.taxablePaise) : 0;
    if (off > 100) mismatched.push(`${label}: list ${rs(r.totalPaise ?? r.taxablePaise ?? 0)}, Ledger ${rs((r.totalPaise != null ? hit.amountPaise : hit.billTax?.taxablePaise) ?? 0)}`);
    else matched++;
    each.push({ state: off > 100 ? 'differs' : 'agrees', ledgerPaise: hit.amountPaise });
  }
  const days = rows.map((r) => r.date).filter(Boolean) as string[];
  const extra = opts.extra && days.length
    ? pool.filter((b) => !used.has(b.id) && b.txnAt && isoDay(b.txnAt) >= days.reduce((a, b) => (a < b ? a : b)) && isoDay(b.txnAt) <= days.reduce((a, b) => (a > b ? a : b))).map((b) => `${b.billNo ?? '(no number)'} ${b.partyName ?? ''}`.trim())
    : [];
  return { rows: rows.length, matched, missing, mismatched, extra, missingIdx, each };
}

/** A person has decided this entry (approved or corrected it): a later sheet or return is reported, never applied over it. */
export const decidedByPerson = (b: { reviewedBy?: string | null; reviewedAt?: Date | null }) => !!b.reviewedAt && !['documents', STATEMENT_ACTOR].includes(b.reviewedBy ?? '');

async function ledgerBills(firmId: string, clientId: string): Promise<LedgerBill[]> {
  return withFirm(firmId, (tx) => tx.select({ id: transactions.id, documentId: transactions.documentId, billKind: transactions.billKind, billNo: transactions.billNo, amountPaise: transactions.amountPaise, reviewState: transactions.reviewState, partyName: transactions.partyName, narration: transactions.narration, reviewedBy: transactions.reviewedBy, reviewedAt: transactions.reviewedAt, txnAt: transactions.txnAt, billTax: transactions.billTax })
    .from(transactions).where(and(eq(transactions.firmId, firmId), eq(transactions.clientId, clientId), sql`${transactions.billKind} is not null`, sql`${transactions.reviewState} not in ('rejected', 'duplicate')`)));
}

async function saveRecon(firmId: string, doc: Doc, what: string, r: Omit<ReturnType<typeof reconcileRows>, 'missingIdx' | 'each'>, extraNote = '', gst2b?: Gst2bResult): Promise<MatchOutcome> {
  const note = `${what} reconciled with the Ledger — no new entries: ${r.matched} of ${r.rows} agree`
    + (r.mismatched.length ? `; ${r.mismatched.length} differ — ${r.mismatched.slice(0, 5).join('; ')}` : '')
    + (r.missing.length ? `; ${r.missing.length} not in the Ledger — ${r.missing.slice(0, 6).join('; ')}` : '')
    + (r.extra.length ? `; ${r.extra.length} in the Ledger but not on the list — ${r.extra.slice(0, 6).join('; ')}` : '')
    + extraNote;
  await save(firmId, doc, { note, filed: 'reconciled', recon: { rows: r.rows, matched: r.matched, missing: r.missing, mismatched: r.mismatched, extra: r.extra }, ...(gst2b ? { gst2b } : {}) });
  await withFirm(firmId, (tx) => tx.insert(auditLog).values({ firmId, actorUserId: null, action: 'document.reconciled', entity: 'client_document', entityId: doc.id, meta: { what, rows: r.rows, matched: r.matched, missing: r.missing.length, mismatched: r.mismatched.length } }));
  return { state: 'entered', note };
}

/**
 * A sales / purchase register (already read row by row), matched with the Ledger's invoices of that side:
 * - a row whose invoice is already in the Ledger (an invoice PDF, WhatsApp, an earlier register) is only checked —
 *   agrees or differs, never entered again;
 * - a row not in the Ledger IS the source of its entry (the client sent no invoice for it): returned in `enter`, and
 *   the caller enters it through the same checks as an invoice read from a PDF;
 * - a row without an invoice number is neither: it cannot be told apart from a later copy, so it is only reported.
 * Only an Excel / CSV register enters (`enterRows`): its figures are exact. A PDF / photo of one is only checked.
 * This document's own earlier entries do not count as "already in the Ledger" (a re-run replaces them).
 */
export async function registerPlan(firmId: string, doc: Doc, invoices: InvoiceRaw[], side: 'sales' | 'purchase', enterRows: boolean) {
  const abs = (v: number | null) => (v == null ? null : Math.abs(v)); // a note is listed with minus amounts
  const rows: InvRow[] = invoices.map((i) => {
    const d = invoiceDate(i.invoice_date);
    return {
      no: i.invoice_no, party: side === 'sales' ? i.buyer_name : i.seller_name, gstin: side === 'sales' ? i.buyer_gstin : i.seller_gstin,
      date: d ? `${d.slice(6)}-${d.slice(3, 5)}-${d.slice(0, 2)}` : null, totalPaise: abs(money(i.total)), taxablePaise: abs(money(i.taxable_value)),
    };
  });
  const kinds = side === 'sales' ? ['sale', 'sale_return'] : ['purchase', 'purchase_return', 'expense'];
  const bills = (await ledgerBills(firmId, doc.clientId)).filter((b) => b.documentId !== doc.id);
  const r = reconcileRows(rows, kinds, bills, { extra: true });
  const label = (i: number) => [rows[i]!.no || '(no number)', rows[i]!.party, rows[i]!.totalPaise != null ? `₹${(rows[i]!.totalPaise! / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 })}` : ''].filter(Boolean).join(' ');
  const enterIdx = enterRows ? r.missingIdx.filter((i) => normNo(rows[i]!.no)) : [];
  const notInLedger = r.missingIdx.filter((i) => !enterIdx.includes(i)).map(label);
  // The client's own purchase register says which bills are capital goods: a bill booked as a fixed asset that it lists
  // as ordinary goods goes to Purchases.
  const listed = invoices.flatMap((inv, i) => {
    if (inv.capital_goods !== false) return [];
    const b = bills.find((x) => x.billKind === 'purchase' && normNo(x.billNo) && normNo(x.billNo) === normNo(inv.invoice_no) && (!rows[i]!.party || !x.partyName || businessNameMatches(x.partyName, rows[i]!.party)));
    return b && (b.billTax as { asset?: boolean } | null)?.asset ? [b] : [];
  });
  const goods = listed.filter((b) => !decidedByPerson(b)), kept = listed.filter(decidedByPerson);
  for (const b of goods) {
    await withFirm(firmId, async (tx) => {
      await tx.update(transactions).set({ billTax: sql`${transactions.billTax} - 'asset' - 'assetName'`, updatedAt: new Date() }).where(and(eq(transactions.firmId, firmId), eq(transactions.id, b.id)));
      await tx.insert(auditLog).values({ firmId, actorUserId: null, action: 'entry.not_an_asset', entity: 'transaction', entityId: b.id, meta: { documentId: doc.id, billNo: b.billNo, reason: 'the purchase register lists it as goods, not capital goods' } });
    });
  }
  const what = side === 'sales' ? 'Sales register' : 'Purchase register';
  const note = (done: { entries: number; review: number; merged: number; duplicates: number }) => `${what}: ${r.rows} rows — `
    + (enterIdx.length ? `${done.entries} entered from the register${done.review ? ` (${done.review} in Review)` : ''}; ` : '')
    + (done.merged ? `${done.merged} joined to an entry already in the Ledger; ` : '')
    + (done.duplicates ? `${done.duplicates} repeated, not entered again; ` : '')
    + `${r.matched} already in the Ledger and agree`
    + (notInLedger.length ? `; ${notInLedger.length} not in the Ledger (not entered: ${enterRows ? 'no invoice number on the row' : 'send the invoice, or the register as Excel'}) — ${notInLedger.slice(0, 6).join('; ')}` : '')
    + (r.mismatched.length ? `; ${r.mismatched.length} in the Ledger but differ — ${r.mismatched.slice(0, 5).join('; ')}` : '')
    + (r.extra.length ? `; ${r.extra.length} in the Ledger but not on the register — ${r.extra.slice(0, 6).join('; ')}` : '')
    + (goods.length ? `; ${goods.length} moved from Fixed Assets to Purchases, as the register lists — ${goods.map((b) => b.billNo).join('; ')}` : '')
    + (kept.length ? `; ${kept.length} approved as a fixed asset but listed as goods, left as approved: check — ${kept.map((b) => b.billNo).join('; ')}` : '');
  const recon = { rows: r.rows, matched: r.matched, missing: notInLedger, mismatched: r.mismatched, extra: r.extra };
  await withFirm(firmId, (tx) => tx.insert(auditLog).values({ firmId, actorUserId: null, action: 'document.register', entity: 'client_document', entityId: doc.id, meta: { what, rows: r.rows, matched: r.matched, toEnter: enterIdx.length, notInLedger: notInLedger.length, mismatched: r.mismatched.length } }));
  return { enter: enterIdx.map((i) => invoices[i]!), note, recon };
}

/** "Oct 2026", "10/2026", "October-2026" → the month's first and last day. */
export function monthOf(period: string): { from: string; to: string } | null {
  const t = period.toLowerCase();
  const names = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  let m = names.findIndex((n) => t.includes(n)) + 1;
  const y = Number(t.match(/20\d{2}/)?.[0] ?? 0);
  if (!m) m = Number(t.match(/\b(0?[1-9]|1[0-2])\s*[-/]\s*20\d{2}/)?.[1] ?? 0);
  if (!m || !y) return null;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${y}-${String(m).padStart(2, '0')}-01`, to: `${y}-${String(m).padStart(2, '0')}-${last}` };
}

const MAYBE_BLOCKED_ITC = /\b(travels?|travelling|cabs?|taxi|bus|tickets?|passenger|car|vehicles?|motor|hotel|rooms?|lodg(e|ing)|restaurant|food|meals?|catering|canteen|tea|coffee|snacks?|refreshments?|gifts?|club|gym|health|medical|insurance)\b/i;

/**
 * The bills that add up to a difference: one bill, else the only two or three that do. Null when none fit, or when more
 * than one set does (naming one would be a guess).
 */
export function billsBehind(diffPaise: number, bills: { label: string; paise: number }[], slack = 100): string[] | null {
  const want = Math.abs(diffPaise), pool = bills.filter((b) => b.paise > 0 && b.paise <= want + slack).slice(0, 60);
  const near = (n: number) => Math.abs(n - want) <= slack;
  const found: string[][] = [];
  for (const a of pool) if (near(a.paise)) found.push([a.label]);
  if (!found.length) for (let i = 0; i < pool.length; i++) for (let j = i + 1; j < pool.length; j++) if (near(pool[i]!.paise + pool[j]!.paise)) found.push([pool[i]!.label, pool[j]!.label]);
  if (!found.length) for (let i = 0; i < pool.length; i++) for (let j = i + 1; j < pool.length; j++) for (let k = j + 1; k < pool.length; k++) if (near(pool[i]!.paise + pool[j]!.paise + pool[k]!.paise)) found.push([pool[i]!.label, pool[j]!.label, pool[k]!.label]);
  return found.length === 1 ? found[0]! : null;
}

async function returnReverseCharge(doc: Doc): Promise<ReturnReverseCharge> {
  if (!/pdf/.test(mimeOf(doc.fileName, doc.mime))) return { liability: null, credit: null };
  return pdfTextRows(await getObject(doc.fileKey)).then((r) => reverseChargeLines(r.rows)).catch(() => ({ liability: null, credit: null }));
}

/** GSTR-1 / GSTR-2B rows reconciled with the Ledger; a GSTR-3B's totals compared with the month's invoices. */
export async function fileGst(firmId: string, doc: Doc, deps: { facts?: FactsExtractor } = {}): Promise<MatchOutcome> {
  // Another business's return (sent to the wrong group, or uploaded under the wrong client): held before it is read or
  // compared, so it never puts credit on hold or takes credit in these books.
  const json = /\.json$/i.test(doc.fileName) || /json/.test(mimeOf(doc.fileName, doc.mime)) ? (await getObject(doc.fileKey)).toString('utf8') : undefined;
  const owner = gstReturnOwner(doc.fileName, json);
  const [client] = owner ? await withFirm(firmId, (tx) => tx.select({ name: clients.name, gstin: clients.gstin }).from(clients).where(eq(clients.id, doc.clientId))) : [];
  const own = (client?.gstin ?? '').toUpperCase().trim();
  if (owner && isGstin(own) && !sameBusiness(owner, own)) {
    const note = `This return belongs to GSTIN ${owner}, not to ${client!.name} (${own}): it was not compared and nothing was changed. Upload it under the right client, or correct the client's GSTIN and check it again`;
    await save(firmId, doc, { note, held: true });
    return { state: 'skipped', note };
  }
  const got = await readFacts(firmId, doc, 'gst', deps);
  if (typeof got === 'string') { await save(firmId, doc, { note: got, held: true }); return { state: 'skipped', note: got }; }
  const f = got.facts;
  const form = (f.form || (doc.docType === 'gst_2b' ? 'GSTR-2B' : '')).toUpperCase();
  const bills = await ledgerBills(firmId, doc.clientId);
  const month = monthOf(f.period);
  if (/3B/.test(form)) {
    if (!month) { const note = 'The GSTR-3B period is not readable: it was not compared'; await save(firmId, doc, { note, held: true }); return { state: 'skipped', note }; }
    // Bills whose credit GSTR-2B put on hold are not in the return's ITC (and their GST is not in the set-off).
    const held = new Set(await ((await import(GST_MODULE)) as { itcOnHoldBills(f: string, c: string): Promise<string[]> }).itcOnHoldBills(firmId, doc.clientId).catch(() => [] as string[]));
    const inMonth = bills.filter((b) => b.txnAt && isoDay(b.txnAt) >= month.from && isoDay(b.txnAt) <= month.to && !held.has((b.billNo ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')));
    const tax = (kinds: string[], k: 'cgstPaise' | 'sgstPaise' | 'igstPaise' | 'taxablePaise') =>
      inMonth.filter((b) => kinds.includes(b.billKind ?? '') && (b.billKind !== 'expense' || (b.billTax as { itc?: boolean } | null)?.itc))
        .reduce((n, b) => n + (((b.billTax as Record<string, number | null> | null)?.[k] ?? 0) * (['credit_note', 'debit_note', 'sale_return', 'purchase_return'].includes(b.billKind ?? '') ? -1 : 1)), 0);
    // Input credit as Books files it, once every inward bill of the month is in Books; else as the Ledger's bills print it.
    const inward = inMonth.filter((b) => ['purchase', 'debit_note', 'purchase_return', 'expense'].includes(b.billKind ?? ''));
    // A bill waiting in Review has no credit yet: it is named apart, and the rest is still taken from Books (blocked credit out).
    const waiting = inward.filter((b) => b.reviewState === 'needs_review'), posted = inward.filter((b) => b.reviewState !== 'needs_review').map((b) => b.id);
    const books = posted.length ? await ((await import(GST_MODULE)) as { booksItc(f: string, c: string, from: string, to: string, ids: string[]): Promise<{ igstPaise: number; cgstPaise: number; sgstPaise: number } | null> }).booksItc(firmId, doc.clientId, month.from, month.to, posted).catch(() => null) : null;
    const itc = (k: 'cgstPaise' | 'sgstPaise' | 'igstPaise') => books?.[k] ?? tax(['purchase', 'debit_note', 'purchase_return', 'expense'], k);
    const gstOf = (b: (typeof inMonth)[number]) => { const t = b.billTax as Record<string, number | null> | null; return (t?.cgstPaise ?? 0) + (t?.sgstPaise ?? 0) + (t?.igstPaise ?? 0); };
    const taxed = (kinds: string[]) => inMonth.filter((b) => kinds.includes(b.billKind ?? '') && gstOf(b) > 0)
      .reduce((n, b) => n + (((b.billTax as Record<string, number | null> | null)?.taxablePaise ?? 0) * (['credit_note', 'sale_return'].includes(b.billKind ?? '') ? -1 : 1)), 0);
    const s = f.summary;
    const checks: [string, number | null, number][] = [
      // Outward taxable supplies only: a sale that carries no GST (exempt / nil-rated) is not in 3.1(a).
      ['outward taxable', money(s.outward_taxable), taxed(['sale', 'credit_note', 'sale_return'])],
      ['output IGST', money(s.out_igst), tax(['sale', 'credit_note', 'sale_return'], 'igstPaise')],
      ['output CGST', money(s.out_cgst), tax(['sale', 'credit_note', 'sale_return'], 'cgstPaise')],
      ['output SGST', money(s.out_sgst), tax(['sale', 'credit_note', 'sale_return'], 'sgstPaise')],
      ['ITC IGST', money(s.itc_igst), itc('igstPaise')],
      ['ITC CGST', money(s.itc_cgst), itc('cgstPaise')],
      ['ITC SGST', money(s.itc_sgst), itc('sgstPaise')],
    ];
    const read = checks.filter(([, v]) => v != null) as [string, number, number][];
    // The bills behind each figure, so a difference names the bill and not only the amount.
    const HEAD: Record<string, 'cgstPaise' | 'sgstPaise' | 'igstPaise' | 'taxablePaise'> = { IGST: 'igstPaise', CGST: 'cgstPaise', SGST: 'sgstPaise' };
    const rcPrinted = await returnReverseCharge(doc);
    // A credit the return shows on its own line, 4(A)(3), is in the return: not a difference of the other ITC.
    const inOwnLine = (k: string, v: number, l: number) => {
      const own = k.startsWith('ITC') ? rcPrinted.credit?.[HEAD[k.split(' ')[1]!] as 'cgstPaise'] ?? 0 : 0;
      return own > 0 && Math.abs(l - v - own) <= 100;
    };
    const behind = (k: string, v: number, l: number) => {
      const credit = k.startsWith('ITC'), head = HEAD[k.split(' ')[1]!] ?? 'taxablePaise';
      const pool = inMonth.filter((b) => (credit ? ['purchase', 'expense'] : ['sale']).includes(b.billKind ?? '')).map((b) => ({
        label: `${b.billNo ?? '(no number)'} ${b.partyName ?? ''}`.trim() + ((b.billTax as { reverseCharge?: boolean } | null)?.reverseCharge ? ' (reverse charge)' : ''),
        paise: (b.billTax as Record<string, number | null> | null)?.[head] ?? 0,
      }));
      if (v > l) return ' — the return has more: a bill of this month may not be in the Ledger yet';
      const names = billsBehind(l - v, pool);
      return names ? ` — the difference is ${names.join(' + ')}: not in the return${credit && names.every((n) => n.endsWith('(reverse charge)')) ? ' with the other credit; reverse-charge credit has its own line, 4(A)(3): check it there' : ''}` : ' — no single bill explains it';
    };
    const off = read.filter(([k, v, l]) => Math.abs(v - l) > 100 && !inOwnLine(k, v, l)).map(([k, v, l]) => `${k}: return ${rs(v)}, Ledger ${rs(l)}${behind(k, v, l)}`);
    // A figure the return does not print, or a nil where the Ledger has bills, is an unfinished copy and not a tax difference.
    const unread = checks.filter(([, v, l]) => v == null && l > 100).map(([k]) => k);
    const nil = read.length > 0 && read.every(([, v]) => v === 0) && read.some(([, , l]) => l > 100);
    const incomplete = nil ? ' · the return shows nil for every figure read, while the Ledger has bills for the month: it looks like a draft or unfinished copy, not a tax difference'
      : unread.length ? ` · not printed or not readable on this return, so not compared: ${unread.join(', ')}` : '';
    const inReview = waiting.length && books ? ` · ${waiting.length} bill(s) of the month wait in Review, their input credit is not counted: ${waiting.slice(0, 5).map((b) => `${b.billNo ?? '(no number)'} ${b.partyName ?? ''}`.trim()).join(', ')}` : '';
    const rcm = await ((await import(GST_MODULE)) as { reverseChargeOf(f: string, c: string, from: string, to: string): Promise<{ duePaise: number; paidPaise: number; pendingPaise: number } | null> }).reverseChargeOf(firmId, doc.clientId, month.from, month.to).catch(() => null);
    // 3.1(d) and 4(A)(3) stand apart from the ordinary figures: each is compared with Books on its own.
    const owed = !rcm || !(rcm.duePaise || rcm.paidPaise) ? '' : ` · reverse charge (compare with 3.1(d) of the return; not part of the figures above): Books has tax due ${rs(rcm.duePaise)}, paid ${rs(rcm.paidPaise)}${rcm.pendingPaise ? `, credit of ${rs(rcm.pendingPaise)} waits until it is paid` : ''}`;
    const rcBills = inMonth.filter((b) => (b.billTax as { reverseCharge?: boolean } | null)?.reverseCharge).map((b) => ({ label: `${b.billNo ?? '(no number)'} ${b.partyName ?? ''}`.trim(), paise: gstOf(b) }));
    const onReturn = rcPrinted.liability && rcPrinted.liability.igstPaise + rcPrinted.liability.cgstPaise + rcPrinted.liability.sgstPaise;
    const due = rcm?.duePaise ?? 0;
    const reverse = owed + (onReturn == null ? (owed ? '. 3.1(d) could not be read from this file: compare it by eye' : '')
      : Math.abs(onReturn - due) <= 100 ? (onReturn ? `. 3.1(d) of the return shows ${rs(onReturn)}: agrees` : '')
        : `${owed ? '.' : ' ·'} 3.1(d) of the return shows reverse-charge tax ${rs(onReturn)}, Books ${rs(due)}${onReturn > due ? ': a reverse-charge bill may not be in the Ledger yet' : (() => { const n = billsBehind(due - onReturn, rcBills); return n ? `: the difference is ${n.join(' + ')}` : ''; })()}. Nothing is adjusted`);
    // The filed return agrees with the Ledger: the month is final, so its GST set-off journal (of the Books' own balances)
    // is posted. Output tax must agree; input credit may be less in the Ledger than the return claims (the Books never
    // use more credit than was filed — the difference is listed), never more.
    // While a bill of the month still waits, the month is final only if the return agrees with it counted too.
    const whole = (k: string, l: number) => (waiting.length && k.startsWith('ITC') ? Math.max(l, tax(['purchase', 'debit_note', 'purchase_return', 'expense'], HEAD[k.split(' ')[1]!] as 'cgstPaise')) : l);
    const blocking = read.map(([k, v, l]) => [k, v, whole(k, l)] as const).filter(([k, v, l]) => Math.abs(v - l) > 100 && !inOwnLine(k, v, l) && !(k.startsWith('ITC') && l < v));
    let setOff = '';
    if (read.length && !blocking.length && !unread.length) {
      // The return was compared with the Ledger: Books takes in what is still on its way first, or the set-off misses it.
      await booksSync(firmId, doc.clientId);
      const mod = (await import(GST_MODULE)) as { postGstSetOff(firmId: string, clientId: string, periodEnd: string): Promise<string> };
      setOff = ` · ${await mod.postGstSetOff(firmId, doc.clientId, month.to)}`;
    }
    return saveRecon(firmId, doc, `GSTR-3B ${f.period}`, { rows: read.length, matched: read.length - off.length, missing: [], mismatched: off, extra: [] },
      `${money(s.cash_paid) ? ` · tax paid in cash ${rs(money(s.cash_paid)!)} is posted from its challan / bank line, not from the return` : ''}${incomplete}${inReview}${reverse}${setOff}`);
  }
  // A filed GSTR-1's summary prints totals, not invoices: they are compared with the month's sales.
  if (!f.invoices.length && month && /GSTR-?1\b/.test(form) && /pdf/.test(mimeOf(doc.fileName, doc.mime))) {
    const t = await pdfTextRows(await getObject(doc.fileKey)).then((r) => gstr1Totals(r.rows)).catch(() => null);
    if (t) {
      const sales = bills.filter((b) => ['sale', 'sale_return', 'credit_note'].includes(b.billKind ?? '') && b.txnAt && isoDay(b.txnAt) >= month.from && isoDay(b.txnAt) <= month.to);
      const sum = (k: 'taxablePaise' | 'igstPaise' | 'cgstPaise' | 'sgstPaise') => sales.reduce((n, b) => n + ((b.billTax as Record<string, number | null> | null)?.[k] ?? 0) * (b.billKind === 'sale' ? 1 : -1), 0);
      const figures = ([['taxable value', 'taxablePaise'], ['IGST', 'igstPaise'], ['CGST', 'cgstPaise'], ['SGST', 'sgstPaise']] as const).map(([label, k]) => ({ label, filed: t[k], ledger: sum(k) }));
      const off = figures.filter((x) => Math.abs(x.filed - x.ledger) > 100).map((x) => `${x.label}: return ${rs(x.filed)}, Ledger ${rs(x.ledger)}`);
      const count = t.documents != null && t.documents !== sales.length ? ` · the return counts ${t.documents} documents, the Ledger has ${sales.length} for the month` : '';
      return saveRecon(firmId, doc, `GSTR-1 ${f.period}`, { rows: 4, matched: 4 - off.length, missing: [], mismatched: off, extra: [] }, `${count} · compared by its totals (this copy does not list the invoices)`);
    }
  }
  if (!f.invoices.length) { const note = `No invoice rows were read on this ${form || 'GST'} file`; await save(firmId, doc, { note, held: true }); return { state: 'skipped', note }; }
  // One file may hold two returns (a "GSTR 1" sheet and a "GSTR2B" sheet): each row is checked on its own side —
  // GSTR-1 against the sales, 2A / 2B against the purchases. Nothing is entered from a return.
  const isSales = (fm: string) => /GSTR-?1\b/.test(fm.toUpperCase()) && !/2[AB]/.test(fm.toUpperCase());
  const groups = new Map<string, typeof f.invoices>();
  for (const i of f.invoices) {
    const fm = (i.form || form || 'GST return').toUpperCase();
    groups.set(fm, [...(groups.get(fm) ?? []), i]);
  }
  const parts: { what: string; r: ReturnType<typeof reconcileRows>; extra: string }[] = [];
  let gst2b: Gst2bResult | undefined;
  for (const [fm, inv] of groups) {
    const sales = isSales(fm);
    const rows: InvRow[] = inv.map((i) => ({ no: i.invoice_no, party: i.party, gstin: i.gstin, date: isoOf(i.date), totalPaise: money(i.total), taxablePaise: money(i.taxable) }));
    const r = reconcileRows(rows, sales ? ['sale', 'sale_return', 'credit_note'] : ['purchase', 'purchase_return', 'debit_note', 'expense'], bills, { extra: true });
    let extra = '';
    if (!sales) {
      // Input credit as the 2B / 2A prints it: what is available, what is not, and what is under reverse charge.
      const tax = (i: (typeof inv)[number]) => (money(i.igst) ?? 0) + (money(i.cgst) ?? 0) + (money(i.sgst) ?? 0);
      const label = (i: (typeof inv)[number]) => `${i.invoice_no || '(no number)'} ${i.party}`.trim();
      const notAvail = inv.filter((i) => i.itc_available.toLowerCase() === 'no');
      const rcm = inv.filter((i) => i.reverse_charge);
      const eligible = inv.filter((i) => i.itc_available.toLowerCase() !== 'no' && !i.reverse_charge).reduce((n, i) => n + (i.note ? -Math.abs(tax(i)) : tax(i)), 0); // a supplier's credit note takes credit back
      extra = ` · input credit available as per ${fm}: ${rs(eligible)}`
        + (notAvail.length ? `; ITC NOT available on ${notAvail.length} — ${notAvail.slice(0, 5).map((i) => `${label(i)} ${rs(tax(i))}`).join('; ')} (do not claim)` : '')
        + (rcm.length ? `; reverse charge on ${rcm.length} — ${rcm.slice(0, 5).map(label).join('; ')} (tax payable by the client, ITC after paying it)` : '')
        + ' · invoices in the Ledger but not in 2B: input credit not available until the supplier files';
      // A bill in Books whose credit the return says is not available: its input GST moves to "ITC on Hold" (once).
      // So is a bill the return shows under another supplier GSTIN than the one printed on the bill (same invoice number
      // and party): the credit sits with that other GSTIN until the supplier corrects it — on hold, never claimed.
      const gstinOf = (b: (typeof bills)[number]) => ((b.billTax as { partyGstin?: string | null } | null)?.partyGstin ?? '').toUpperCase().trim();
      const otherGstin = inv.filter((i) => i.itc_available.toLowerCase() !== 'no' && isGstin((i.gstin ?? '').toUpperCase().trim()) && bills.some((x) =>
        ['purchase', 'expense'].includes(x.billKind ?? '') && normNo(x.billNo) && normNo(x.billNo) === normNo(i.invoice_no) && (!i.party || !x.partyName || businessNameMatches(x.partyName, i.party))
        && isGstin(gstinOf(x)) && gstinOf(x) !== (i.gstin ?? '').toUpperCase().trim()));
      if (/2[AB]/.test(fm) || doc.docType === 'gst_2b') {
        const signed = (v: number | null, note: boolean) => (v == null ? null : note ? -Math.abs(v) : v);
        gst2b ??= { month: month?.from.slice(0, 7) ?? '', rows: [], extra: [] };
        gst2b.extra.push(...r.extra);
        gst2b.rows.push(...inv.map((i, n) => ({
          no: i.invoice_no, party: i.party, gstin: i.gstin, date: rows[n]!.date, note: i.note,
          taxablePaise: signed(money(i.taxable), i.note), igstPaise: signed(money(i.igst) ?? 0, i.note)!, cgstPaise: signed(money(i.cgst) ?? 0, i.note)!, sgstPaise: signed(money(i.sgst) ?? 0, i.note)!,
          totalPaise: signed(money(i.total), i.note), itc: (['yes', 'no'].includes(i.itc_available.toLowerCase()) ? i.itc_available.toLowerCase() : '') as 'yes' | 'no' | '', reverseCharge: !!i.reverse_charge,
          state: r.each[n]!.state === 'missing' && otherGstin.includes(i) ? ('gstin' as const) : r.each[n]!.state, ledgerPaise: signed(r.each[n]!.ledgerPaise, i.note),
        })));
      }
      if (otherGstin.length) extra += `; GSTIN differs from the bill on ${otherGstin.length} — ${otherGstin.slice(0, 5).map(label).join('; ')} (ITC on hold until the supplier corrects it)`;
      // An expense bill booked without input credit because it does not print the client's GSTIN: the return shows the
      // supplier reported it against that GSTIN, with credit available, for the same amount — so the credit is taken.
      // Food, travel and vehicles are usually blocked credit (s.17(5)) even when 2B lists them: said, never taken here.
      const credited: string[] = [], blocked: string[] = [], decided: string[] = [];
      for (const i of inv.filter((x) => x.itc_available.toLowerCase() === 'yes' && !x.reverse_charge && !otherGstin.includes(x) && tax(x) > 0)) {
        const total = money(i.total);
        const b = bills.find((x) => x.billKind === 'expense' && !x.billTax && normNo(x.billNo) && normNo(x.billNo) === normNo(i.invoice_no) && !!x.partyName && !!i.party && businessNameMatches(x.partyName, i.party));
        if (!b || total == null || b.amountPaise == null || Math.abs(total - b.amountPaise) > 100) continue;
        if (decidedByPerson(b)) { decided.push(`${label(i)} ${rs(tax(i))}`); continue; }
        if (MAYBE_BLOCKED_ITC.test(`${b.partyName} ${b.narration ?? ''}`)) { blocked.push(`${label(i)} ${rs(tax(i))}`); continue; }
        const billTax = { itc: true, partyGstin: i.gstin.toUpperCase().trim() || null, taxablePaise: money(i.taxable), cgstPaise: money(i.cgst), sgstPaise: money(i.sgst), igstPaise: money(i.igst) };
        await withFirm(firmId, async (tx) => {
          await tx.update(transactions).set({ billTax, updatedAt: new Date() }).where(and(eq(transactions.firmId, firmId), eq(transactions.id, b.id)));
          await tx.insert(auditLog).values({ firmId, actorUserId: null, action: 'entry.itc_from_2b', entity: 'transaction', entityId: b.id, meta: { documentId: doc.id, billNo: b.billNo, taxPaise: tax(i) } });
        });
        credited.push(`${label(i)} ${rs(tax(i))}`);
      }
      if (decided.length) extra += `; approved without input credit, left as approved: check — ${decided.slice(0, 5).join('; ')}`;
      if (blocked.length) extra += `; not taken, credit on food / travel / vehicles is usually blocked — ${blocked.slice(0, 5).join('; ')}`;
      if (credited.length) {
        extra += `; input credit taken on ${credited.length} expense bill(s) this return confirms — ${credited.slice(0, 5).join('; ')}`;
        await scheduleBooksSync(firmId, doc.clientId, 'document');
      }
      const hold = [...notAvail, ...otherGstin].flatMap((i) => {
        const b = bills.find((x) => ['purchase', 'expense'].includes(x.billKind ?? '') && normNo(x.billNo) && normNo(x.billNo) === normNo(i.invoice_no) && (!i.party || !x.partyName || businessNameMatches(x.partyName, i.party)));
        const t = b?.billTax as { itc?: boolean; igstPaise?: number | null; cgstPaise?: number | null; sgstPaise?: number | null } | null | undefined;
        if (!b?.txnAt || !t || (b.billKind === 'expense' && !t.itc)) return [];
        return [{ billNo: b.billNo!, party: b.partyName ?? i.party, date: isoDay(b.txnAt), igstPaise: t.igstPaise ?? 0, cgstPaise: t.cgstPaise ?? 0, sgstPaise: t.sgstPaise ?? 0 }];
      });
      if (hold.length) {
        const mod = (await import(GST_MODULE)) as { postItcHold(firmId: string, clientId: string, rows: typeof hold): Promise<string> };
        const note = await mod.postItcHold(firmId, doc.clientId, hold).catch((e: Error) => `ITC on hold not moved — ${e.message}`);
        if (note) extra += ` · ${note}`;
      }
      // A bill put on hold earlier that this return now lists as available, under the GSTIN the bill prints (or none, with the same bill number, name and tax).
      const freed = inv.filter((i) => i.itc_available.toLowerCase() === 'yes' && !i.reverse_charge && !otherGstin.includes(i) && tax(i) > 0 && bills.some((x) =>
        ['purchase', 'expense'].includes(x.billKind ?? '') && normNo(x.billNo) && normNo(x.billNo) === normNo(i.invoice_no) && (!i.party || !x.partyName || businessNameMatches(x.partyName, i.party))
        && gstinAgrees(gstinOf(x), i.gstin)))
        .map((i) => ({ billNo: i.invoice_no, party: i.party, taxPaise: tax(i) }));
      if (freed.length && month) {
        const mod = (await import(GST_MODULE)) as { releaseItcHold(firmId: string, clientId: string, bills: typeof freed, periodEnd: string): Promise<string> };
        const note = await mod.releaseItcHold(firmId, doc.clientId, freed, month.to).catch((e: Error) => `ITC not released — ${e.message}`);
        if (note) extra += ` · ${note}`;
      }
    }
    parts.push({ what: `${fm} ${f.period}`.trim(), r, extra });
  }
  if (parts.length === 1) return saveRecon(firmId, doc, parts[0]!.what, parts[0]!.r, parts[0]!.extra, gst2b);
  // Two returns in one file: one note per return, and the totals of both in the recon.
  const sum = parts.reduce((a, p) => ({ rows: a.rows + p.r.rows, matched: a.matched + p.r.matched, missing: [...a.missing, ...p.r.missing], mismatched: [...a.mismatched, ...p.r.mismatched], extra: [...a.extra, ...p.r.extra] }),
    { rows: 0, matched: 0, missing: [] as string[], mismatched: [] as string[], extra: [] as string[] });
  const detail = parts.map((p) => `${p.what}: ${p.r.matched} of ${p.r.rows} agree${p.r.mismatched.length ? `, ${p.r.mismatched.length} differ` : ''}${p.r.missing.length ? `, ${p.r.missing.length} not in the Ledger` : ''}${p.extra}`).join(' | ');
  return saveRecon(firmId, doc, parts.map((p) => p.what).join(' + '), sum, ` — ${detail}`, gst2b);
}

const ASSETS_MODULE = '@ledgerlens/modules/data-entry/server/autoAssets';

/** Asset register / depreciation schedule / asset sale: depreciation and sales posted in Books (autoAssets.ts). */
export async function fileAssetsDoc(firmId: string, doc: Doc, deps: { facts?: FactsExtractor } = {}): Promise<MatchOutcome> {
  const got = await readFacts(firmId, doc, 'assets', deps);
  if (typeof got === 'string') { await save(firmId, doc, { note: got, held: true }); return { state: 'skipped', note: got }; }
  const mod = (await import(ASSETS_MODULE)) as { fileAssets(firmId: string, clientId: string, docId: string, f: FactsRaw<'assets'>): Promise<{ state: 'posted' | 'held'; note: string }> };
  const out = await mod.fileAssets(firmId, doc.clientId, doc.id, got.facts);
  await save(firmId, doc, out.state === 'posted' ? { note: out.note } : { note: out.note, held: true });
  return { state: out.state === 'posted' ? 'entered' : 'skipped', note: out.note };
}

const TDS_MODULE = '@ledgerlens/modules/data-entry/server/autoTds';
const GST_MODULE = '@ledgerlens/modules/data-entry/server/autoGst';
const OPENINGS_MODULE = '@ledgerlens/modules/data-entry/server/autoOpenings';
interface TdsRowIn { party: string; weDeducted: boolean; tdsPaise: number; date: string; billNo: string | null; section: string }

/** TDS certificate / 26AS / working: each row matched to the invoice it names (or the party's bill of that amount). */
export async function fileTds(firmId: string, doc: Doc, deps: { facts?: FactsExtractor } = {}): Promise<MatchOutcome> {
  const got = await readFacts(firmId, doc, 'tds', deps);
  if (typeof got === 'string') { await save(firmId, doc, { note: got, held: true }); return { state: 'skipped', note: got }; }
  const bills = await ledgerBills(firmId, doc.clientId);
  const [client] = await withFirm(firmId, (tx) => tx.select({ name: clients.name }).from(clients).where(eq(clients.id, doc.clientId)));
  const missing: string[] = [], mismatched: string[] = [];
  let matched = 0, deducted = 0;
  const post: TdsRowIn[] = [];
  // Money the client received (receipts, bank credits): a customer's TDS is real only when a payment shows it was held
  // back — the invoice less what came in, or what came in plus the TDS making up the gross printed on the paper.
  const receipts = await withFirm(firmId, (tx) => tx.select({ billNo: transactions.billNo, amountPaise: transactions.amountPaise, partyName: transactions.partyName, txnAt: transactions.txnAt })
    .from(transactions).where(and(eq(transactions.firmId, firmId), eq(transactions.clientId, doc.clientId), eq(transactions.direction, 'inflow'), sql`${transactions.billKind} is null`, sql`${transactions.reviewState} not in ('rejected', 'duplicate')`)));
  const named = (a: string | null | undefined, b: string | null | undefined) => !!a?.trim() && !!b?.trim() && businessNameMatches(a, b);
  const isClient = (n: string) => named(n, client?.name);
  const partyOf = (kinds: string[], n: string) => bills.some((b) => kinds.includes(b.billKind ?? '') && named(b.partyName, n));
  const dayGap = (a: Date | null, iso: string | null) => (a && iso ? Math.abs(a.getTime() - Date.parse(`${iso}T00:00:00Z`)) / 86_400_000 : Infinity);
  for (const r of got.facts.rows) {
    const amount = money(r.amount), tds = money(r.tds) ?? 0;
    deducted += tds;
    // The business deducted (it paid a supplier) or suffered (a customer paid it) the tax: the client printed as the
    // deductor; or, the deductor not recognised, a deductee who is one of the client's suppliers (never the client).
    const weDeducted = isClient(r.deductor) || (!isClient(r.deductee) && partyOf(['purchase', 'expense'], r.deductee) && !partyOf(['sale'], r.deductor));
    const party = weDeducted ? r.deductee : r.deductor;
    const kinds = weDeducted ? ['purchase', 'expense'] : ['sale'];
    const date = isoOf(r.date);
    const label = `${party} ${r.section} ${rs(tds)}`;
    // The invoice it names; a printed reference that is no bill number (a challan, a CIN) falls back to the party's
    // bill of that amount — the one nearest the date when the party has several (rent every month).
    const byRef = r.reference ? bills.find((b) => kinds.includes(b.billKind ?? '') && normNo(b.billNo) && normNo(b.billNo) === normNo(r.reference)) : undefined;
    const byParty = amount == null ? [] : bills.filter((b) => kinds.includes(b.billKind ?? '') && named(b.partyName, party) && (b.billTax?.taxablePaise === amount || b.amountPaise === amount))
      .sort((a, b) => dayGap(a.txnAt, date) - dayGap(b.txnAt, date));
    const hit = byRef ?? (byParty.length === 1 || (byParty.length > 1 && dayGap(byParty[0]!.txnAt, date) <= 20 && dayGap(byParty[1]!.txnAt, date) > 20) ? byParty[0] : undefined);
    const fromParty = receipts.filter((x) => named(x.partyName, party) || (hit && normNo(x.billNo) && normNo(x.billNo) === normNo(hit.billNo)));
    if (!hit) {
      // A customer's TDS on a bill from before the books (an opening bill): the receipt that came in net of it, on
      // that day, is the evidence — what came in plus the TDS is the gross the paper prints.
      const net = !weDeducted && tds > 0 && amount != null ? fromParty.filter((x) => x.amountPaise != null && x.amountPaise + tds === amount && dayGap(x.txnAt, date) <= 3) : [];
      if (net.length === 1) {
        matched++;
        post.push({ party, weDeducted, tdsPaise: tds, date: date ?? '', billNo: net[0]!.billNo, section: r.section });
      } else missing.push(label);
      continue;
    }
    // The paper prints the taxable value, the invoice value, or what was paid net of this TDS: any of them agrees.
    const near = (v: number | null | undefined) => v != null && amount != null && Math.abs(v - amount) <= 100;
    if (amount != null && hit.billTax?.taxablePaise != null && !near(hit.billTax.taxablePaise) && !near(hit.amountPaise) && !near((hit.amountPaise ?? 0) - tds)) {
      mismatched.push(`${label}: paid ${rs(amount)}, invoice ${rs(hit.billTax.taxablePaise)}`);
      continue;
    }
    if (!weDeducted && tds > 0) {
      // A customer's TDS must agree with the money: the invoice less the receipts against it, or one receipt plus
      // this TDS making up the invoice. No receipt yet: it waits (checked again when one arrives). Disagreeing: reported.
      const against = fromParty.filter((x) => normNo(x.billNo) && normNo(x.billNo) === normNo(hit.billNo)).reduce((n, x) => n + (x.amountPaise ?? 0), 0);
      const agrees = fromParty.some((x) => x.amountPaise != null && x.amountPaise + tds === hit.amountPaise) || (against > 0 && (hit.amountPaise ?? 0) - against === tds);
      if (!agrees) {
        if (!fromParty.length) missing.push(`${label}: no payment from ${party} in the Ledger yet`);
        else mismatched.push(`${label}: the payments for ${hit.billNo ?? 'the invoice'} do not leave ${rs(tds)} short — check this TDS figure`);
        continue;
      }
    }
    matched++;
    // Printed TDS on a matched invoice settles that part of the bill (the payment was net of it).
    if (tds > 0) post.push({ party: hit.partyName ?? party, weDeducted, tdsPaise: tds, date: date ?? '', billNo: hit.billNo ?? (r.reference || null), section: r.section });
  }
  let posted = '';
  if (post.length) {
    const mod = (await import(TDS_MODULE)) as { postTdsRows(firmId: string, clientId: string, docId: string, rows: TdsRowIn[]): Promise<{ posted: number; notes: string[] }> };
    const out = await mod.postTdsRows(firmId, doc.clientId, doc.id, post).catch((e: Error) => ({ posted: 0, notes: [e.message] }));
    posted = `${out.posted ? ` · ${out.posted} TDS journal(s) posted in Books` : ''}${out.notes.length ? ` · ${out.notes.slice(0, 3).join('; ')}` : ''}`;
  }
  return saveRecon(firmId, doc, 'TDS', { rows: got.facts.rows.length, matched, missing, mismatched, extra: [] },
    `${deducted ? ` · TDS ${rs(deducted)} — the payment to the government posts from its challan` : ''}${posted}`);
}

/** A party's statement of account / ledger copy: its invoices matched to the Ledger; the closing balance is reported. */
export async function filePartyStatement(firmId: string, doc: Doc, deps: { facts?: FactsExtractor } = {}): Promise<MatchOutcome> {
  const got = await readFacts(firmId, doc, 'statement', deps);
  if (typeof got === 'string') { await save(firmId, doc, { note: got, held: true }); return { state: 'skipped', note: got }; }
  const f = got.facts;
  const bills = (await ledgerBills(firmId, doc.clientId)).filter((b) => !f.party || (b.partyName && businessNameMatches(b.partyName, f.party)));
  const rows: InvRow[] = f.rows
    .filter((r) => /inv|bill|\b[a-z]{2,5}[/-]?\d/i.test(r.ref) && !/opening|balance|receipt|payment|paid|neft|upi|rtgs|cheque/i.test(r.ref))
    .map((r) => ({ no: r.ref.replace(/^.*?(?:inv(?:oice)?|bill)\s*(?:no\.?|#)?\s*/i, '').trim(), party: '', gstin: '', date: isoOf(r.date), totalPaise: money(r.debit) ?? money(r.credit), taxablePaise: null }));
  const closing = money(f.closing);
  // A statement closing the day before the books begin gives that party's opening balance (same checks as a list).
  let opening = '';
  const side = f.closing_side === 'party_owes_business' || f.closing_side === 'business_owes_party' ? f.closing_side : '';
  const mod = (await import(OPENINGS_MODULE)) as { partyOpeningFromStatement(firmId: string, clientId: string, clientName: string, s: { party: string; asOf: string | null; closingPaise: number | null; side: typeof side }): Promise<{ state: string; note: string } | null> };
  const [client] = await withFirm(firmId, (tx) => tx.select({ name: clients.name }).from(clients).where(eq(clients.id, doc.clientId)));
  const out = await mod.partyOpeningFromStatement(firmId, doc.clientId, client?.name ?? '', { party: f.party, asOf: isoOf(f.as_of), closingPaise: closing, side });
  if (out) opening = out.state === 'set' ? ` · opening balance set from this statement: ${out.note}` : ` · not used as the opening balance: ${out.note}`;
  // Bill by bill against Books: the party's balance on the statement's date and the bills Books still holds open.
  let books = '';
  const pos = await (mod as unknown as { partyBooksPosition(firmId: string, clientId: string, party: string, asOf: string | null): Promise<{ ledger: string; side: 'receivable' | 'payable'; totalPaise: number; bills: { ref: string; pendingPaise: number }[] } | null> })
    .partyBooksPosition(firmId, doc.clientId, f.party, isoOf(f.as_of)).catch(() => null);
  if (pos && closing != null && side) {
    const theirs = (side === 'party_owes_business' ? 1 : -1) * Math.abs(closing);
    const ours = (pos.side === 'receivable' ? 1 : -1) * pos.totalPaise;
    const onStatement = new Set(rows.map((r) => normNo(r.no)).filter(Boolean));
    const notOnStatement = pos.bills.filter((b) => !onStatement.has(normNo(b.ref))).map((b) => `${b.ref} ${rs(b.pendingPaise)}`);
    books = ` · Books (${pos.ledger}) ${rs(Math.abs(ours))} ${ours >= 0 ? 'receivable' : 'payable'}: ${Math.abs(theirs - ours) <= 100 ? 'agrees with their closing balance' : `differs from their closing balance by ${rs(Math.abs(theirs - ours))}`}`
      + (notOnStatement.length ? `; open in Books but not on their statement — ${notOnStatement.slice(0, 6).join('; ')}` : '');
  } else if (closing != null) {
    books = ` · their closing balance ${rs(Math.abs(closing))} as on ${f.as_of || '(date not printed)'}${pos ? '' : ' — no ledger for this party in Books yet'}`;
  }
  return saveRecon(firmId, doc, `Statement of account${f.party ? ` from ${f.party}` : ''}`, reconcileRows(rows, ['sale', 'purchase', 'expense', 'credit_note', 'debit_note'], bills), books + opening);
}

// ── bank-line matching (challans, loans) ─────────────────────────────────
interface BankLine { id: string; direction: string; amountPaise: number | null; txnAt: Date | null; category: string | null; billTax: unknown }

async function bankLines(firmId: string, clientId: string) {
  return withFirm(firmId, async (tx) => {
    const lines: BankLine[] = await tx.select({ id: transactions.id, direction: transactions.direction, amountPaise: transactions.amountPaise, txnAt: transactions.txnAt, category: transactions.category, billTax: transactions.billTax })
      .from(transactions).where(and(eq(transactions.firmId, firmId), eq(transactions.clientId, clientId), // a message about the payment ("tempo loan EMI 12350") that took its bank line stands for that line
        or(eq(transactions.source, 'statement'), sql`(${transactions.source} = 'text' and ${transactions.bankLineId} is not null and ${transactions.billKind} is null and ${transactions.reviewedBy} is null)`), sql`${transactions.reviewState} not in ('rejected', 'duplicate')`));
    const stmts = await tx.select({ from: bankStatements.periodStart, to: bankStatements.periodEnd }).from(bankStatements)
      .where(and(eq(bankStatements.firmId, firmId), eq(bankStatements.clientId, clientId), eq(bankStatements.parseStatus, 'parsed')));
    // Covered only once the statement's lines are Ledger entries (they are entered a little after it is read).
    const days = lines.filter((l) => l.txnAt).map((l) => isoDay(l.txnAt!));
    const covered = (iso: string) => stmts.some((s) => s.from && s.to && isoDay(s.from) <= iso && isoDay(s.to) >= iso && days.some((d) => d >= isoDay(s.from!) && d <= isoDay(s.to!)));
    return { lines, covered };
  });
}

/** The one bank line of this amount and direction near the date (closest wins; a tie is never guessed). */
export function pickLine(lines: BankLine[], direction: 'inflow' | 'outflow', amountPaise: number, iso: string, used: Set<string>, window: [number, number] = [-3, 7]): BankLine | 'tie' | null {
  const t = at(iso).getTime();
  const near = lines.filter((l) => !used.has(l.id) && l.direction === direction && l.amountPaise === amountPaise && l.txnAt
    && l.txnAt.getTime() - t >= window[0] * DAY - DAY / 2 && l.txnAt.getTime() - t <= window[1] * DAY + DAY / 2);
  if (!near.length) return null;
  const gap = (l: BankLine) => Math.abs(l.txnAt!.getTime() - t);
  const best = Math.min(...near.map(gap));
  const closest = near.filter((l) => gap(l) === best);
  return closest.length > 1 ? 'tie' : closest[0]!;
}

async function finish(firmId: string, doc: Doc, what: string, matched: string[], pending: string[], held: string[], more: Partial<DocumentResult> & { copies?: string[] } = {}): Promise<MatchOutcome> {
  const { copies = [], ...extra } = more;
  const note = [
    copies.length ? `${copies.length} already known — ${copies.slice(0, 5).join('; ')} (the same challan sent again, nothing entered twice)` : '',
    matched.length ? `${matched.length} matched to the bank statement — ${matched.slice(0, 6).join('; ')} (posted from that bank line, no new entry)` : '',
    pending.length ? `${pending.length} waiting for the bank statement of that date — ${pending.slice(0, 4).join('; ')}` : '',
    held.length ? `${held.length} need a correction — ${held.slice(0, 5).join('; ')}` : '',
  ].filter(Boolean).join(' · ') || `Nothing to match on this ${what}`;
  await save(firmId, doc, { ...extra, note, matched: matched.length, ...(held.length ? { held: true } : pending.length ? { pending: true } : matched.length ? { filed: 'matched' as const } : copies.length ? { filed: 'reference' as const } : { held: true }) });
  if (matched.length || extra.rentTds) await scheduleBooksSync(firmId, doc.clientId, 'document');
  logger.info({ firmId, documentId: doc.id, what, matched: matched.length, pending: pending.length, held: held.length }, 'document: matched with the bank');
  return { state: 'entered', note };
}

const isGstin = (g: string) => /^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/.test(g);
/** The bill's and the return's GSTIN name the same supplier; one that is not printed says nothing against it. */
export const gstinAgrees = (bill: string | null | undefined, row: string | null | undefined): boolean => {
  const [a, b] = [bill, row].map((g) => (g ?? '').toUpperCase().trim()) as [string, string];
  return !isGstin(a) || !isGstin(b) || a === b;
};

const TAX_CATEGORY: Record<string, string> = { gst: 'tax_gst', tds: 'tax_tds', advance_tax: 'tax_advance', self_assessment_tax: 'tax_self', pf: 'tax_pf', esi: 'tax_esi', professional_tax: 'tax_pt', other: 'tax_other' };

/** Tax challans: each payment is found on the bank statement and posted to its tax ledger — never entered twice. */
export async function fileChallan(firmId: string, doc: Doc, deps: { facts?: FactsExtractor } = {}): Promise<MatchOutcome> {
  const got = await readFacts(firmId, doc, 'challan', deps);
  if (typeof got === 'string') { await save(firmId, doc, { note: got, held: true }); return { state: 'skipped', note: got }; }
  const { lines, covered } = await bankLines(firmId, doc.clientId);
  const used = new Set<string>(), matched: string[] = [], pending: string[] = [], held: string[] = [], copies: string[] = [];
  // Challans another document of this client already showed (a receipt and its copy print the same reference).
  const refs: string[] = [];
  const earlier = await withFirm(firmId, (tx) => tx.select({ name: clientDocuments.fileName, result: clientDocuments.result }).from(clientDocuments)
    .where(and(eq(clientDocuments.clientId, doc.clientId), eq(clientDocuments.docType, 'tax_challan'), sql`${clientDocuments.result} ? 'challans'`, sql`(${clientDocuments.createdAt}, ${clientDocuments.id}) < (select d.created_at, d.id from client_documents d where d.id = ${doc.id})`)));
  for (const c of got.facts.challans) {
    const amount = money(c.amount), iso = isoOf(c.date);
    const label = `${c.tax.toUpperCase().replace(/_/g, ' ')} ${amount != null ? rs(amount) : ''} ${iso ?? ''}`.trim();
    if (amount == null || !iso) { held.push(`${label}: the ${amount == null ? 'amount' : 'date'} is not readable`); continue; }
    const ref = normNo(c.reference);
    const id = ref.length >= 6 ? [c.tax, iso, Math.abs(amount), ref].join('|') : null;
    if (id) {
      const same = earlier.find((d) => d.result?.challans?.includes(id));
      if (same) { copies.push(`${label} is on ${same.name}`); continue; }
      refs.push(id);
    }
    // Last month's tax, owed when the books opened, is paid off in the ledger that holds it.
    const owedIn = await ((await import(OPENINGS_MODULE)) as { openingTaxLedger(f: string, cl: string, tax: string, paise: number): Promise<string | null> }).openingTaxLedger(firmId, doc.clientId, c.tax, Math.abs(amount));
    const plain = TAX_CATEGORY[c.tax] ?? 'tax_other';
    const category = owedIn ? `opening:${owedIn}` : plain;
    const hit = pickLine(lines, 'outflow', Math.abs(amount), iso, used, [-7, 7]); // paid through a consultant, the money leaves some days before the challan
    if (hit === 'tie') { held.push(`${label}: more than one bank payment of that amount — pick it in Ledger`); continue; }
    if (!hit) { (covered(iso) ? held : pending).push(covered(iso) ? `${label}: not on the bank statement — check the date / amount` : label); continue; }
    used.add(hit.id);
    if (hit.category && hit.category !== category && hit.category !== plain) { held.push(`${label}: that bank line is already explained as ${hit.category} — not changed`); continue; }
    if (hit.category !== category) {
      // Under the client's lock and only while the line is still unexplained: another paper read at the same moment wins once.
      const took = await withFirm(firmId, async (tx) => {
        await lockClient(tx, doc.clientId);
        const r = await tx.update(transactions).set({ category, updatedAt: new Date() }).where(and(eq(transactions.id, hit.id), sql`(${transactions.category} is null or ${transactions.category} in (${category}, ${plain}))`)).returning({ id: transactions.id });
        if (r.length) await tx.insert(auditLog).values({ firmId, actorUserId: null, action: 'transaction.explained', entity: 'transaction', entityId: hit.id, meta: { documentId: doc.id, category, challan: c.reference } });
        return r.length > 0;
      });
      if (!took) { held.push(`${label}: that bank line was explained otherwise meanwhile — not changed`); continue; }
    }
    matched.push(label);
  }
  // TDS the challan pays on rent was deducted in the month before: Books adds it to that month's rent (autoTds).
  const tds = got.facts.challans.filter((c) => c.tax === 'tds');
  const day = tds.length === 1 && !copies.length ? isoOf(tds[0]!.date) : null;
  const rent = day && /pdf/.test(mimeOf(doc.fileName, doc.mime)) ? await pdfTextRows(await getObject(doc.fileKey)).then((r) => rentTdsOnChallan(r.rows)).catch(() => null) : null;
  const month = day ? new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 2, 1)).toISOString().slice(0, 7) : '';
  return finish(firmId, doc, 'challan', matched, pending, held, { copies, ...(refs.length ? { challans: refs } : {}), ...(rent ? { rentTds: { paise: rent, month } } : {}) });
}

/** Loan papers: the disbursal and the EMIs on the bank statement are split by the lender's figures. */
export async function fileLoan(firmId: string, doc: Doc, deps: { facts?: FactsExtractor; today?: string } = {}): Promise<MatchOutcome> {
  const got = await readFacts(firmId, doc, 'loan', deps);
  if (typeof got === 'string') { await save(firmId, doc, { note: got, held: true }); return { state: 'skipped', note: got }; }
  const f = got.facts;
  const printed = f.lender.replace(/\b(ltd|limited|pvt|private)\b\.?/gi, '').replace(/\s+/g, ' ').trim();
  // The lenders this client's Ledger already knows (from other papers of its loans).
  const known = await withFirm(firmId, (tx) => tx.selectDistinct({ lender: sql<string>`${transactions.billTax}->'loan'->>'lender'` }).from(transactions)
    .where(and(eq(transactions.clientId, doc.clientId), sql`${transactions.category} in ('loan_in', 'loan_emi')`, sql`${transactions.billTax}->'loan'->>'lender' is not null`)));
  const named = [...new Set(known.map((k) => k.lender).filter((l) => l && l !== 'Term'))];
  // A paper that does not print the lender (an EMI sheet): the client's one loan is that lender's; with two or more
  // loans it stays unnamed ("Term") rather than guessed.
  const lender = printed || (named.length === 1 ? named[0]! : 'Term');
  // The lender printed now, the client's only loan: entries filed earlier from a paper without the lender's name
  // join that lender's loan account (Books re-posts them), so one loan is never split over two ledgers.
  if (printed && named.every((l) => l === printed)) {
    await withFirm(firmId, async (tx) => {
      await lockClient(tx, doc.clientId);
      const rows = await tx.select({ id: transactions.id, billTax: transactions.billTax }).from(transactions)
        .where(and(eq(transactions.clientId, doc.clientId), sql`${transactions.category} in ('loan_in', 'loan_emi')`, sql`${transactions.billTax}->'loan'->>'lender' = 'Term'`, isNull(transactions.reviewedBy)));
      for (const r of rows) {
        const bt = r.billTax as unknown as { loan: Record<string, unknown> } & Record<string, unknown>;
        await tx.update(transactions).set({ billTax: { ...bt, loan: { ...bt.loan, lender: printed } } as never, partyName: `${printed} (loan)`, updatedAt: new Date() }).where(eq(transactions.id, r.id));
        await tx.insert(auditLog).values({ firmId, actorUserId: null, action: 'transaction.explained', entity: 'transaction', entityId: r.id, meta: { documentId: doc.id, lender: printed, why: 'the loan paper names the lender' } });
      }
    });
  }
  const today = deps.today ?? isoDay(new Date());
  const { lines, covered } = await bankLines(firmId, doc.clientId);
  const used = new Set<string>();
  // A bank line already explained by another paper of this loan (sanction letter, schedule, statement) is matched.
  const explained = (category: string, amount: number, iso: string) => {
    const hit = pickLine(lines.filter((l) => l.category === category), category === 'loan_in' ? 'inflow' : 'outflow', amount, iso, used, [-3, 5]);
    if (hit && hit !== 'tie') { used.add(hit.id); return true; }
    return false;
  };
  const matched: string[] = [], pending: string[] = [], held: string[] = [];
  const mark = async (line: BankLine, category: string, loan: Record<string, unknown>) => {
    const billTax = { partyGstin: null, taxablePaise: null, cgstPaise: null, sgstPaise: null, igstPaise: null, loan: { lender, ...loan } };
    if (line.category && line.category !== category) return false;
    const took = await withFirm(firmId, async (tx) => {
      await lockClient(tx, doc.clientId);
      const r = await tx.update(transactions).set({ category, billTax: billTax as never, partyName: `${lender} (loan)`, updatedAt: new Date(),
        // Held only because the loan's split was not known: the lender's paper gives it.
        ...(category === 'loan_emi' ? { validationFlags: sql`array_remove(${transactions.validationFlags}, 'LEDGER_UNCLEAR')`, reviewState: sql`case when ${transactions.reviewState} = 'needs_review' and ${transactions.validationFlags} = array['LEDGER_UNCLEAR']::text[] then 'auto_approved'::review_state else ${transactions.reviewState} end` } : {}) }).where(and(eq(transactions.id, line.id), sql`(${transactions.category} is null or ${transactions.category} = ${category})`)).returning({ id: transactions.id });
      if (r.length) await tx.insert(auditLog).values({ firmId, actorUserId: null, action: 'transaction.explained', entity: 'transaction', entityId: line.id, meta: { documentId: doc.id, category, loan } });
      return r.length > 0;
    });
    if (!took) return false;
    used.add(line.id);
    return true;
  };
  // 1. Disbursal: the amount credited = loan − fee − GST on the fee (as the sanction letter prints them).
  const principal = money(f.principal), fee = money(f.processing_fee) ?? 0, feeGst = money(f.fee_gst) ?? 0;
  const net = money(f.net_disbursed) ?? (principal != null ? principal - fee - feeGst : null);
  const dIso = isoOf(f.disbursal_date);
  if (principal != null && net != null && dIso) {
    if (net + fee + feeGst !== principal) held.push(`disbursal: credited ${rs(net)} + fee ${rs(fee)} + GST ${rs(feeGst)} ≠ loan ${rs(principal)}`);
    else {
      const hit = explained('loan_in', net, dIso) ? null : pickLine(lines.filter((l) => !l.category), 'inflow', net, dIso, used, [-2, 5]);
      if (used.size && !hit) matched.push(`disbursal ${rs(net)} (already explained)`);
      else if (hit === 'tie') held.push(`disbursal ${rs(net)}: more than one bank credit of that amount`);
      else if (hit) { if (await mark(hit, 'loan_in', { kind: 'disbursal', principalPaise: principal, feePaise: fee, feeGstPaise: feeGst, ...(/igst/i.test(f.fee_gst_type ?? '') ? { feeGstIgst: true } : {}) })) matched.push(`disbursal ${rs(net)}`); else held.push(`disbursal ${rs(net)}: that bank line is already explained otherwise`); }
      else if (covered(dIso)) held.push(`disbursal ${rs(net)} on ${dIso}: not on the bank statement`);
      else pending.push(`disbursal ${dIso}`);
    }
  }
  // 2. Each EMI that has fallen due: principal + interest from the schedule (a future instalment is not expected yet).
  for (const s of f.schedule) {
    const iso = isoOf(s.date), emi = money(s.emi), interest = money(s.interest), princ = money(s.principal);
    if (!iso || iso > today) continue;
    const label = `EMI ${s.no || ''} ${iso}`.replace(/\s+/g, ' ');
    if (emi != null && explained('loan_emi', emi, iso)) { matched.push(`${label} ${rs(emi)} (already explained)`); continue; }
    if (emi == null || interest == null || princ == null) { held.push(`${label}: the schedule's EMI / interest / principal is not readable`); continue; }
    if (princ + interest !== emi) { held.push(`${label}: principal ${rs(princ)} + interest ${rs(interest)} ≠ EMI ${rs(emi)} on the schedule`); continue; }
    const hit = pickLine(lines.filter((l) => !l.category || l.category === 'loan_emi'), 'outflow', emi, iso, used, [-3, 5]);
    if (hit === 'tie') { held.push(`${label}: more than one bank debit of ${rs(emi)}`); continue; }
    if (!hit) { (covered(iso) ? held : pending).push(covered(iso) ? `${label} ${rs(emi)}: not on the bank statement` : label); continue; }
    if (await mark(hit, 'loan_emi', { kind: 'emi', principalPaise: princ, interestPaise: interest, instalment: Number(s.no) || undefined })) matched.push(`${label} ${rs(emi)}`);
    else held.push(`${label}: that bank line is already explained otherwise`);
  }
  if (!matched.length && !pending.length && !held.length) {
    const note = `Loan papers${f.lender ? ` from ${f.lender}` : ''}: no disbursal or EMI due yet to match — kept for when they fall due`;
    await save(firmId, doc, { note, filed: 'reference' });
    return { state: 'entered', note };
  }
  return finish(firmId, doc, 'loan', matched, pending, held);
}

/** GST / TDS papers that are checked against the Ledger (and post the set-off / TDS journals once they agree). */
export const RECHECKED_RECON = ['gst_return', 'gst_2b', 'tds'] as const;

/** What the client's Ledger holds now, in one string: it changes whenever an entry is added, changed or removed. */
async function ledgerMark(firmId: string, clientId: string): Promise<string> {
  const [r] = await withFirm(firmId, (tx) => tx.select({ n: sql<number>`count(*)::int`, at: sql<string>`coalesce(max(${transactions.updatedAt}), 'epoch')::text` })
    .from(transactions).where(and(eq(transactions.clientId, clientId), sql`${transactions.reviewState} not in ('rejected', 'duplicate')`)));
  return `${r?.n ?? 0}@${r?.at ?? ''}`;
}

/**
 * Documents matched again when what they wait for may have arrived (after a bank statement is read, and after each
 * Books sync): payments / challans / EMIs waiting for their bank line, and GST / TDS papers that did not yet agree with
 * the Ledger (read before the invoices they list were entered). A paper is checked again only when the Ledger changed
 * since its last check, so this never loops; its saved read is reused (no new AI cost) and its journals post once.
 */
export async function recheckPending(firmId: string, clientId: string, enter: (firmId: string, documentId: string) => Promise<unknown>) {
  await settleBillSides(firmId, clientId);
  await settleOpeningLiabilities(firmId, clientId);
  const docs = await withFirm(firmId, (tx) => tx.select({ id: clientDocuments.id }).from(clientDocuments)
    .where(and(eq(clientDocuments.firmId, firmId), eq(clientDocuments.clientId, clientId), eq(clientDocuments.status, 'sorted'),
      sql`((${clientDocuments.result} ->> 'pending') = 'true' or ((${clientDocuments.result} ->> 'held') = 'true' and ${clientDocuments.docType} in ('customer_payments', 'supplier_payments', 'advances', 'tax_challan', 'loan')))`)));
  for (const d of docs) await enter(firmId, d.id);
  const mark = await ledgerMark(firmId, clientId);
  const open = await withFirm(firmId, (tx) => tx.select({ id: clientDocuments.id, docType: clientDocuments.docType }).from(clientDocuments)
    .where(and(eq(clientDocuments.firmId, firmId), eq(clientDocuments.clientId, clientId), eq(clientDocuments.status, 'sorted'),
      // GST / TDS papers that did not agree yet; asset registers always (a month closes, its sale invoice arrives), and a
      // held disposal note after it (the register may have posted that sale).
      sql`((${clientDocuments.docType} in ${sql.raw(`(${RECHECKED_RECON.map((k) => `'${k}'`).join(', ')})`)}
        and (jsonb_array_length(coalesce(${clientDocuments.result} -> 'recon' -> 'missing', '[]'::jsonb)) > 0 or jsonb_array_length(coalesce(${clientDocuments.result} -> 'recon' -> 'mismatched', '[]'::jsonb)) > 0))
        or ${clientDocuments.docType} = 'asset_register'
        or (${clientDocuments.docType} = 'asset_disposal' and (${clientDocuments.result} ->> 'held') = 'true'))`,
      sql`coalesce(${clientDocuments.result} ->> 'ledgerMark', '') <> ${mark}`)));
  // GSTR-2B first (it may put credit on hold), TDS next, the 3B last (its set-off uses what the others left).
  const order = (t: string | null) => (t === 'asset_register' ? 0 : t === 'asset_disposal' ? 0.5 : t === 'gst_2b' ? 1 : t === 'tds' ? 2 : 3);
  open.sort((a, b) => order(a.docType) - order(b.docType));
  for (const d of open) {
    await enter(firmId, d.id);
    // Remembered after the check: the same Ledger is never checked twice.
    await withFirm(firmId, (tx) => tx.update(clientDocuments).set({ result: sql`coalesce(${clientDocuments.result}, '{}'::jsonb) || ${JSON.stringify({ ledgerMark: mark })}::jsonb` }).where(eq(clientDocuments.id, d.id)));
  }
  return { rechecked: docs.length + open.length };
}
