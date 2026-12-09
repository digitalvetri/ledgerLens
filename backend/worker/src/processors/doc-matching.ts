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
import { and, auditLog, bankStatements, clientDocuments, clients, eq, sql, transactions, withFirm, type DocumentResult } from '@ledgerlens/db';
import { bumpUsage, getObject, logger, publish, scheduleBooksSync } from '@ledgerlens/server';
import { mimeOf } from './documents';
import { readOnce } from './read-once';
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
async function readFacts<K extends FactsKind>(firmId: string, doc: Doc, kind: K, deps: { facts?: FactsExtractor }): Promise<FactsResult<K> | string> {
  const fx = deps.facts ?? (await factsFor(firmId));
  if (!fx) return 'No AI key (Settings → API keys): this document was not read';
  const mime = mimeOf(doc.fileName, doc.mime);
  const sheet = /spreadsheet|excel|csv|text\/plain/.test(mime) || /\.(xlsx|csv)$/i.test(doc.fileName);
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
  if (got.costMicroUsd) await withFirm(firmId, (tx) => bumpUsage(tx, firmId, { sonnet: 1, costMicroUsd: got.costMicroUsd }));
  return got;
}

// ── invoice reconciliation ───────────────────────────────────────────────
export interface InvRow { no: string; party: string; gstin: string; date: string | null; totalPaise: number | null; taxablePaise: number | null }
interface LedgerBill { id: string; documentId?: string | null; billKind: string | null; billNo: string | null; amountPaise: number | null; partyName: string | null; txnAt: Date | null; billTax: { partyGstin?: string | null; taxablePaise?: number | null } | null }

/** Each row against the Ledger's invoices of that side; within the rows' dates, Ledger invoices not on the list are "extra". */
export function reconcileRows(rows: InvRow[], kinds: string[], bills: LedgerBill[], opts: { extra?: boolean } = {}) {
  const pool = bills.filter((b) => kinds.includes(b.billKind ?? ''));
  const used = new Set<string>();
  const missing: string[] = [], mismatched: string[] = [];
  /** index of each row not found in the Ledger (a register enters these) */
  const missingIdx: number[] = [];
  let matched = 0;
  for (const [i, r] of rows.entries()) {
    const label = `${r.no || '(no number)'}${r.party ? ` ${r.party}` : ''}`;
    const hits = pool.filter((b) => !used.has(b.id) && normNo(b.billNo) && normNo(b.billNo) === normNo(r.no)
      && (!r.gstin || !b.billTax?.partyGstin || r.gstin.toUpperCase() === b.billTax.partyGstin.toUpperCase())
      && (!r.party || !b.partyName || businessNameMatches(b.partyName, r.party) || !!(r.gstin && b.billTax?.partyGstin)));
    const hit = hits[0];
    if (!hit) { missing.push(label); missingIdx.push(i); continue; }
    used.add(hit.id);
    const off = r.totalPaise != null && hit.amountPaise != null ? Math.abs(r.totalPaise - hit.amountPaise)
      : r.taxablePaise != null && hit.billTax?.taxablePaise != null ? Math.abs(r.taxablePaise - hit.billTax.taxablePaise) : 0;
    if (off > 100) mismatched.push(`${label}: list ${rs(r.totalPaise ?? r.taxablePaise ?? 0)}, Ledger ${rs((r.totalPaise != null ? hit.amountPaise : hit.billTax?.taxablePaise) ?? 0)}`);
    else matched++;
  }
  const days = rows.map((r) => r.date).filter(Boolean) as string[];
  const extra = opts.extra && days.length
    ? pool.filter((b) => !used.has(b.id) && b.txnAt && isoDay(b.txnAt) >= days.reduce((a, b) => (a < b ? a : b)) && isoDay(b.txnAt) <= days.reduce((a, b) => (a > b ? a : b))).map((b) => `${b.billNo ?? '(no number)'} ${b.partyName ?? ''}`.trim())
    : [];
  return { rows: rows.length, matched, missing, mismatched, extra, missingIdx };
}

async function ledgerBills(firmId: string, clientId: string): Promise<LedgerBill[]> {
  return withFirm(firmId, (tx) => tx.select({ id: transactions.id, documentId: transactions.documentId, billKind: transactions.billKind, billNo: transactions.billNo, amountPaise: transactions.amountPaise, partyName: transactions.partyName, txnAt: transactions.txnAt, billTax: transactions.billTax })
    .from(transactions).where(and(eq(transactions.firmId, firmId), eq(transactions.clientId, clientId), sql`${transactions.billKind} is not null`, sql`${transactions.reviewState} not in ('rejected', 'duplicate')`)));
}

async function saveRecon(firmId: string, doc: Doc, what: string, r: Omit<ReturnType<typeof reconcileRows>, 'missingIdx'>, extraNote = ''): Promise<MatchOutcome> {
  const note = `${what} reconciled with the Ledger — no new entries: ${r.matched} of ${r.rows} agree`
    + (r.mismatched.length ? `; ${r.mismatched.length} differ — ${r.mismatched.slice(0, 5).join('; ')}` : '')
    + (r.missing.length ? `; ${r.missing.length} not in the Ledger — ${r.missing.slice(0, 6).join('; ')}` : '')
    + (r.extra.length ? `; ${r.extra.length} in the Ledger but not on the list — ${r.extra.slice(0, 6).join('; ')}` : '')
    + extraNote;
  await save(firmId, doc, { note, filed: 'reconciled', recon: { rows: r.rows, matched: r.matched, missing: r.missing, mismatched: r.mismatched, extra: r.extra } });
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
 * This document's own earlier entries do not count as "already in the Ledger" (a re-run replaces them).
 */
export async function registerPlan(firmId: string, doc: Doc, invoices: InvoiceRaw[], side: 'sales' | 'purchase') {
  const rows: InvRow[] = invoices.map((i) => {
    const d = invoiceDate(i.invoice_date);
    return {
      no: i.invoice_no, party: side === 'sales' ? i.buyer_name : i.seller_name, gstin: side === 'sales' ? i.buyer_gstin : i.seller_gstin,
      date: d ? `${d.slice(6)}-${d.slice(3, 5)}-${d.slice(0, 2)}` : null, totalPaise: money(i.total), taxablePaise: money(i.taxable_value),
    };
  });
  const kinds = side === 'sales' ? ['sale', 'credit_note'] : ['purchase', 'debit_note', 'expense'];
  const bills = (await ledgerBills(firmId, doc.clientId)).filter((b) => b.documentId !== doc.id);
  const r = reconcileRows(rows, kinds, bills, { extra: true });
  const enterIdx = r.missingIdx.filter((i) => normNo(rows[i]!.no));
  const noNumber = r.missingIdx.filter((i) => !normNo(rows[i]!.no)).map((i) => rows[i]!.party || `row ${i + 1}`);
  const what = side === 'sales' ? 'Sales register' : 'Purchase register';
  const note = `${what}: ${r.rows} rows — ${enterIdx.length} entered from the register (no invoice for them in the Ledger), ${r.matched} already in the Ledger and agree`
    + (r.mismatched.length ? `; ${r.mismatched.length} already in the Ledger but differ (not entered) — ${r.mismatched.slice(0, 5).join('; ')}` : '')
    + (noNumber.length ? `; ${noNumber.length} without an invoice number (not entered) — ${noNumber.slice(0, 5).join('; ')}` : '')
    + (r.extra.length ? `; ${r.extra.length} in the Ledger but not on the register — ${r.extra.slice(0, 6).join('; ')}` : '');
  const recon = { rows: r.rows, matched: r.matched, missing: noNumber, mismatched: r.mismatched, extra: r.extra };
  await withFirm(firmId, (tx) => tx.insert(auditLog).values({ firmId, actorUserId: null, action: 'document.register', entity: 'client_document', entityId: doc.id, meta: { what, rows: r.rows, matched: r.matched, enter: enterIdx.length, mismatched: r.mismatched.length, noNumber: noNumber.length } }));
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

/** GSTR-1 / GSTR-2B rows reconciled with the Ledger; a GSTR-3B's totals compared with the month's invoices. */
export async function fileGst(firmId: string, doc: Doc, deps: { facts?: FactsExtractor } = {}): Promise<MatchOutcome> {
  const got = await readFacts(firmId, doc, 'gst', deps);
  if (typeof got === 'string') { await save(firmId, doc, { note: got, held: true }); return { state: 'skipped', note: got }; }
  const f = got.facts;
  const form = (f.form || (doc.docType === 'gst_2b' ? 'GSTR-2B' : '')).toUpperCase();
  const bills = await ledgerBills(firmId, doc.clientId);
  const month = monthOf(f.period);
  if (/3B/.test(form)) {
    if (!month) { const note = 'The GSTR-3B period is not readable: it was not compared'; await save(firmId, doc, { note, held: true }); return { state: 'skipped', note }; }
    const inMonth = bills.filter((b) => b.txnAt && isoDay(b.txnAt) >= month.from && isoDay(b.txnAt) <= month.to);
    const tax = (kinds: string[], k: 'cgstPaise' | 'sgstPaise' | 'igstPaise' | 'taxablePaise') =>
      inMonth.filter((b) => kinds.includes(b.billKind ?? '')).reduce((n, b) => n + (((b.billTax as Record<string, number | null> | null)?.[k] ?? 0) * (b.billKind === 'credit_note' || b.billKind === 'debit_note' ? -1 : 1)), 0);
    const s = f.summary;
    const checks: [string, number | null, number][] = [
      ['outward taxable', money(s.outward_taxable), tax(['sale', 'credit_note'], 'taxablePaise')],
      ['output IGST', money(s.out_igst), tax(['sale', 'credit_note'], 'igstPaise')],
      ['output CGST', money(s.out_cgst), tax(['sale', 'credit_note'], 'cgstPaise')],
      ['output SGST', money(s.out_sgst), tax(['sale', 'credit_note'], 'sgstPaise')],
      ['ITC IGST', money(s.itc_igst), tax(['purchase', 'debit_note'], 'igstPaise')],
      ['ITC CGST', money(s.itc_cgst), tax(['purchase', 'debit_note'], 'cgstPaise')],
      ['ITC SGST', money(s.itc_sgst), tax(['purchase', 'debit_note'], 'sgstPaise')],
    ];
    const read = checks.filter(([, v]) => v != null) as [string, number, number][];
    const off = read.filter(([, v, l]) => Math.abs(v - l) > 100).map(([k, v, l]) => `${k}: return ${rs(v)}, Ledger ${rs(l)}`);
    // The filed return agrees with the Ledger: the month is final, so its GST set-off journal is posted in Books.
    let setOff = '';
    if (read.length && !off.length) {
      const mod = (await import(GST_MODULE)) as { postGstSetOff(firmId: string, clientId: string, periodEnd: string): Promise<string> };
      setOff = ` · ${await mod.postGstSetOff(firmId, doc.clientId, month.to)}`;
    }
    return saveRecon(firmId, doc, `GSTR-3B ${f.period}`, { rows: read.length, matched: read.length - off.length, missing: [], mismatched: off, extra: [] },
      `${money(s.cash_paid) ? ` · tax paid in cash ${rs(money(s.cash_paid)!)} is posted from its challan / bank line, not from the return` : ''}${setOff}`);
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
  for (const [fm, inv] of groups) {
    const sales = isSales(fm);
    const rows: InvRow[] = inv.map((i) => ({ no: i.invoice_no, party: i.party, gstin: i.gstin, date: isoOf(i.date), totalPaise: money(i.total), taxablePaise: money(i.taxable) }));
    const r = reconcileRows(rows, sales ? ['sale', 'credit_note'] : ['purchase', 'debit_note', 'expense'], bills, { extra: true });
    let extra = '';
    if (!sales) {
      // Input credit as the 2B / 2A prints it: what is available, what is not, and what is under reverse charge.
      const tax = (i: (typeof inv)[number]) => (money(i.igst) ?? 0) + (money(i.cgst) ?? 0) + (money(i.sgst) ?? 0);
      const label = (i: (typeof inv)[number]) => `${i.invoice_no || '(no number)'} ${i.party}`.trim();
      const notAvail = inv.filter((i) => i.itc_available.toLowerCase() === 'no');
      const rcm = inv.filter((i) => i.reverse_charge);
      const eligible = inv.filter((i) => i.itc_available.toLowerCase() !== 'no' && !i.reverse_charge).reduce((n, i) => n + tax(i), 0);
      extra = ` · input credit available as per ${fm}: ${rs(eligible)}`
        + (notAvail.length ? `; ITC NOT available on ${notAvail.length} — ${notAvail.slice(0, 5).map((i) => `${label(i)} ${rs(tax(i))}`).join('; ')} (do not claim)` : '')
        + (rcm.length ? `; reverse charge on ${rcm.length} — ${rcm.slice(0, 5).map(label).join('; ')} (tax payable by the client, ITC after paying it)` : '')
        + ' · invoices in the Ledger but not in 2B: input credit not available until the supplier files';
    }
    parts.push({ what: `${fm} ${f.period}`.trim(), r, extra });
  }
  if (parts.length === 1) return saveRecon(firmId, doc, parts[0]!.what, parts[0]!.r, parts[0]!.extra);
  // Two returns in one file: one note per return, and the totals of both in the recon.
  const sum = parts.reduce((a, p) => ({ rows: a.rows + p.r.rows, matched: a.matched + p.r.matched, missing: [...a.missing, ...p.r.missing], mismatched: [...a.mismatched, ...p.r.mismatched], extra: [...a.extra, ...p.r.extra] }),
    { rows: 0, matched: 0, missing: [] as string[], mismatched: [] as string[], extra: [] as string[] });
  const detail = parts.map((p) => `${p.what}: ${p.r.matched} of ${p.r.rows} agree${p.r.mismatched.length ? `, ${p.r.mismatched.length} differ` : ''}${p.r.missing.length ? `, ${p.r.missing.length} not in the Ledger` : ''}${p.extra}`).join(' | ');
  return saveRecon(firmId, doc, parts.map((p) => p.what).join(' + '), sum, ` — ${detail}`);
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
  for (const r of got.facts.rows) {
    const amount = money(r.amount), tds = money(r.tds) ?? 0;
    deducted += tds;
    // The business deducted (it paid a supplier) or suffered (a customer paid it) the tax.
    const weDeducted = client?.name ? businessNameMatches(r.deductor, client.name) : false;
    const party = weDeducted ? r.deductee : r.deductor;
    const kinds = weDeducted ? ['purchase', 'expense'] : ['sale'];
    const hit = bills.find((b) => kinds.includes(b.billKind ?? '') && ((r.reference && normNo(b.billNo) === normNo(r.reference)) || (!r.reference && b.partyName && businessNameMatches(b.partyName, party) && amount != null && (b.billTax?.taxablePaise === amount || b.amountPaise === amount))));
    const label = `${party} ${r.section} ${rs(tds)}`;
    if (!hit) missing.push(label);
    else if (amount != null && hit.billTax?.taxablePaise != null && Math.abs(hit.billTax.taxablePaise - amount) > 100 && Math.abs((hit.amountPaise ?? 0) - amount) > 100) mismatched.push(`${label}: paid ${rs(amount)}, invoice ${rs(hit.billTax.taxablePaise)}`);
    else {
      matched++;
      // Printed TDS on a matched invoice settles that part of the bill (the payment was net of it).
      if (tds > 0) post.push({ party: hit.partyName ?? party, weDeducted, tdsPaise: tds, date: isoOf(r.date) ?? '', billNo: hit.billNo ?? (r.reference || null), section: r.section });
    }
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
  return saveRecon(firmId, doc, `Statement of account${f.party ? ` from ${f.party}` : ''}`, reconcileRows(rows, ['sale', 'purchase', 'expense', 'credit_note', 'debit_note'], bills),
    (closing != null ? ` · their closing balance ${rs(Math.abs(closing))} as on ${f.as_of || '(date not printed)'} — compare with the party's ledger in Books` : '') + opening);
}

// ── bank-line matching (challans, loans) ─────────────────────────────────
interface BankLine { id: string; direction: string; amountPaise: number | null; txnAt: Date | null; category: string | null; billTax: unknown }

async function bankLines(firmId: string, clientId: string) {
  return withFirm(firmId, async (tx) => {
    const lines: BankLine[] = await tx.select({ id: transactions.id, direction: transactions.direction, amountPaise: transactions.amountPaise, txnAt: transactions.txnAt, category: transactions.category, billTax: transactions.billTax })
      .from(transactions).where(and(eq(transactions.firmId, firmId), eq(transactions.clientId, clientId), eq(transactions.source, 'statement'), sql`${transactions.reviewState} not in ('rejected', 'duplicate')`));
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

async function finish(firmId: string, doc: Doc, what: string, matched: string[], pending: string[], held: string[]): Promise<MatchOutcome> {
  const note = [
    matched.length ? `${matched.length} matched to the bank statement — ${matched.slice(0, 6).join('; ')} (posted from that bank line, no new entry)` : '',
    pending.length ? `${pending.length} waiting for the bank statement of that date — ${pending.slice(0, 4).join('; ')}` : '',
    held.length ? `${held.length} need a correction — ${held.slice(0, 5).join('; ')}` : '',
  ].filter(Boolean).join(' · ') || `Nothing to match on this ${what}`;
  await save(firmId, doc, { note, matched: matched.length, ...(held.length ? { held: true } : pending.length ? { pending: true } : matched.length ? { filed: 'matched' as const } : { held: true }) });
  if (matched.length) await scheduleBooksSync(firmId, doc.clientId, 'document');
  logger.info({ firmId, documentId: doc.id, what, matched: matched.length, pending: pending.length, held: held.length }, 'document: matched with the bank');
  return { state: 'entered', note };
}

const TAX_CATEGORY: Record<string, string> = { gst: 'tax_gst', tds: 'tax_tds', advance_tax: 'tax_advance', self_assessment_tax: 'tax_self', pf: 'tax_pf', esi: 'tax_esi', professional_tax: 'tax_pt', other: 'tax_other' };

/** Tax challans: each payment is found on the bank statement and posted to its tax ledger — never entered twice. */
export async function fileChallan(firmId: string, doc: Doc, deps: { facts?: FactsExtractor } = {}): Promise<MatchOutcome> {
  const got = await readFacts(firmId, doc, 'challan', deps);
  if (typeof got === 'string') { await save(firmId, doc, { note: got, held: true }); return { state: 'skipped', note: got }; }
  const { lines, covered } = await bankLines(firmId, doc.clientId);
  const used = new Set<string>(), matched: string[] = [], pending: string[] = [], held: string[] = [];
  for (const c of got.facts.challans) {
    const amount = money(c.amount), iso = isoOf(c.date);
    const label = `${c.tax.toUpperCase().replace(/_/g, ' ')} ${amount != null ? rs(amount) : ''} ${iso ?? ''}`.trim();
    if (amount == null || !iso) { held.push(`${label}: the ${amount == null ? 'amount' : 'date'} is not readable`); continue; }
    const category = TAX_CATEGORY[c.tax] ?? 'tax_other';
    const hit = pickLine(lines, 'outflow', Math.abs(amount), iso, used, [-2, 7]);
    if (hit === 'tie') { held.push(`${label}: more than one bank payment of that amount — pick it in Ledger`); continue; }
    if (!hit) { (covered(iso) ? held : pending).push(covered(iso) ? `${label}: not on the bank statement — check the date / amount` : label); continue; }
    used.add(hit.id);
    if (hit.category && hit.category !== category) { held.push(`${label}: that bank line is already explained as ${hit.category} — not changed`); continue; }
    if (hit.category !== category) {
      await withFirm(firmId, async (tx) => {
        await tx.update(transactions).set({ category, updatedAt: new Date() }).where(eq(transactions.id, hit.id));
        await tx.insert(auditLog).values({ firmId, actorUserId: null, action: 'transaction.explained', entity: 'transaction', entityId: hit.id, meta: { documentId: doc.id, category, challan: c.reference } });
      });
    }
    matched.push(label);
  }
  return finish(firmId, doc, 'challan', matched, pending, held);
}

/** Loan papers: the disbursal and the EMIs on the bank statement are split by the lender's figures. */
export async function fileLoan(firmId: string, doc: Doc, deps: { facts?: FactsExtractor; today?: string } = {}): Promise<MatchOutcome> {
  const got = await readFacts(firmId, doc, 'loan', deps);
  if (typeof got === 'string') { await save(firmId, doc, { note: got, held: true }); return { state: 'skipped', note: got }; }
  const f = got.facts;
  const lender = f.lender.replace(/\b(ltd|limited|pvt|private)\b\.?/gi, '').replace(/\s+/g, ' ').trim() || 'Term';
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
    await withFirm(firmId, async (tx) => {
      await tx.update(transactions).set({ category, billTax: billTax as never, partyName: `${lender} (loan)`, updatedAt: new Date() }).where(eq(transactions.id, line.id));
      await tx.insert(auditLog).values({ firmId, actorUserId: null, action: 'transaction.explained', entity: 'transaction', entityId: line.id, meta: { documentId: doc.id, category, loan } });
    });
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

/** After a bank statement is read: documents that waited for it are matched again. */
export async function recheckPending(firmId: string, clientId: string, enter: (firmId: string, documentId: string) => Promise<unknown>) {
  const docs = await withFirm(firmId, (tx) => tx.select({ id: clientDocuments.id }).from(clientDocuments)
    .where(and(eq(clientDocuments.firmId, firmId), eq(clientDocuments.clientId, clientId), eq(clientDocuments.status, 'sorted'),
      sql`((${clientDocuments.result} ->> 'pending') = 'true' or ((${clientDocuments.result} ->> 'held') = 'true' and ${clientDocuments.docType} in ('customer_payments', 'supplier_payments', 'advances', 'tax_challan', 'loan')))`)));
  for (const d of docs) await enter(firmId, d.id);
  return { rechecked: docs.length };
}
