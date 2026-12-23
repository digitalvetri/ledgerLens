/**
 * Client Documents → cash book (Excel / CSV). Its receipts and payments become cash entries in the Ledger, then
 * Books, by the usual rules: the particulars name the head ("tea", "rent", "cash sale"), a party ("paid to X") settles
 * that party, a Tally-style "To X" / "By X" posts to the client's own Books ledger X (held when Books has no such
 * ledger — never guessed).
 *
 * Checked first, and nothing is entered while it fails: every date readable, the book's printed balance agreeing row
 * by row, the closing cash agreeing, and cash never below zero (from the book's opening, else the cash account's).
 * Then, row by row:
 * - cash withdrawn from / deposited into the bank is not entered here: it comes from the bank statement (one Contra);
 *   when the statement has not given it yet, the row is held saying so;
 * - a row already in the Ledger as cash (a WhatsApp bill paid in cash, an earlier upload) is not entered again;
 * - the same row twice in the book (date, amount and particulars) is held, not doubled.
 * The book's opening becomes the cash account's opening when it has none. Safe to run again.
 */
import { randomUUID } from 'node:crypto';
import { readSheets } from '@ledgerlens/core';
import { cashBookChecks, readCashBook } from '@ledgerlens/core/cash-book';
import { FLAGS } from '@ledgerlens/core/validate';
import { and, auditLog, bankAccounts, clientDocuments, eq, isNull, ne, sql, transactions, withFirm, type Tx } from '@ledgerlens/db';
import { getObject, insertEntry, lockClient, logger, publish, scheduleBooksSync } from '@ledgerlens/server';
import { mimeOf } from './documents';
import { readPaymentRecords } from '@ledgerlens/core/payment-records';
import { fileRecords } from './payment-records';
import { businessNameMatches } from '@ledgerlens/core/extraction/bill';

/** The bill's party is the cash book row's party, or is named in its particulars ("Hotel Kovai Grand — stay"). */
function namesParty(billParty: string | null, rowParty: string | null | undefined, particulars: string): boolean {
  if (!billParty) return false;
  if (rowParty && businessNameMatches(billParty, rowParty)) return true;
  const n = (v: string) => v.toLowerCase().replace(/\b(m\/s|pvt|private|ltd|limited|llp)\b\.?/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
  const b = n(billParty);
  if (b.length >= 4 && n(particulars).includes(b)) return true;
  // "SpeedLine Couriers" in "Courier charges — SpeedLine": the party's own (distinctive) words, not its trade words,
  // all appear in the row. The caller still requires the same amount and day, so a name alone never matches.
  const stem = (w: string) => w.replace(/(ies)$/, 'y').replace(/(?<=[a-z]{3})s$/, '');
  const own = b.split(' ').map(stem).filter((w) => w.length >= 4 && !TRADE_WORDS.has(w));
  const row = new Set(n(particulars).split(' ').map(stem));
  return own.length > 0 && own.some((w) => w.length >= 5) && own.every((w) => row.has(w));
}

/** Words that say what a business does, not which one it is ("SpeedLine Couriers", "Red Route Travels"). */
const TRADE_WORDS = new Set(['courier', 'travel', 'service', 'solution', 'system', 'enterprise', 'trader', 'store', 'mart', 'agency', 'hotel', 'restaurant',
  'industry', 'company', 'corporation', 'associate', 'brother', 'son', 'international', 'india', 'global', 'shop', 'centre', 'center', 'work', 'electrical',
  'hardware', 'stationery', 'medical', 'pharmacy', 'printer', 'print', 'motor', 'automobile', 'transport', 'logistic', 'supplier', 'distributor', 'export', 'import']);

const DAY = 86_400_000;
const rs = (p: number) => `₹${(p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`;

/**
 * The other order: the cash book was entered first and the bill (a hotel / courier slip, an invoice whose payment mode
 * is not printed) arrives after it. The cash book row for the same party, amount and day (party, amount and date must
 * all agree — never the amount alone) is that bill being paid in cash: it is told so — it becomes the payment to
 * the bill's party instead of a second expense, so the head is debited once (by the bill) and the party is settled.
 * Only an untouched auto-entered cash book row is changed (never one a person approved or edited); exactly one must
 * match. Returns the row it explained, if any. Runs inside the bill's own transaction (client lock held).
 */
export async function settleByCashBook(tx: Tx, firmId: string, clientId: string, bill: { id: string; amountPaise: number | null; txnAt: Date | null; partyName: string | null; direction: 'inflow' | 'outflow'; billKind: string | null; payMode: string | null; documentId: string }): Promise<string | null> {
  if (!bill.amountPaise || !bill.txnAt || !bill.partyName) return null;
  if (bill.payMode && bill.payMode !== 'unknown') return null;
  const side = bill.billKind === 'sale' ? 'inflow' : bill.billKind === 'expense' || bill.billKind === 'purchase' ? 'outflow' : null;
  if (!side || side !== bill.direction) return null;
  const rows = await tx.select({ id: transactions.id, partyName: transactions.partyName, narration: transactions.narration, txnAt: transactions.txnAt })
    .from(transactions)
    .where(and(eq(transactions.firmId, firmId), eq(transactions.clientId, clientId), eq(transactions.source, 'bill'), isNull(transactions.billKind),
      eq(transactions.category, 'cash_book'), eq(transactions.payMode, 'cash'), eq(transactions.direction, side), eq(transactions.amountPaise, bill.amountPaise),
      eq(transactions.reviewState, 'auto_approved'), isNull(transactions.reviewedBy), ne(transactions.documentId, bill.documentId),
      sql`abs(extract(epoch from (${transactions.txnAt} - ${bill.txnAt.toISOString()}::timestamptz))) <= 86400`));
  const named = rows.filter((r) => namesParty(bill.partyName, r.partyName, (r.narration ?? '').replace(/ · from .*$/, '')));
  if (named.length !== 1) return null;
  const row = named[0]!;
  const payFor = side === 'inflow' ? 'customer' : 'supplier';
  await tx.update(transactions).set({ partyName: bill.partyName, category: payFor, updatedAt: new Date() }).where(eq(transactions.id, row.id));
  await tx.insert(auditLog).values({ firmId, actorUserId: null, action: 'transaction.explained', entity: 'transaction', entityId: row.id,
    meta: { documentId: bill.documentId, bill: bill.id, partyName: bill.partyName, category: payFor, why: 'the bill this cash book row paid arrived after it' } });
  return row.id;
}

export interface CashOutcome { state: 'entered' | 'skipped'; entries: number; note: string }

export async function fileCashBook(firmId: string, doc: typeof clientDocuments.$inferSelect): Promise<CashOutcome> {
  const save = async (result: NonNullable<typeof doc.result>) => {
    await withFirm(firmId, (tx) => tx.update(clientDocuments).set({ result }).where(eq(clientDocuments.id, doc.id)));
    await publish(firmId, { type: 'document', clientId: doc.clientId, documentId: doc.id, status: 'sorted' });
  };
  const hold = async (note: string): Promise<CashOutcome> => { await save({ note, held: true }); return { state: 'skipped', entries: 0, note }; };
  const mime = mimeOf(doc.fileName, doc.mime);
  if (!(/spreadsheet|excel|csv|text\/plain/.test(mime) || /\.(xlsx|csv)$/i.test(doc.fileName))) return hold('A cash book is read from Excel / CSV: upload it as Excel or CSV');
  const sheets = await readSheets(await getObject(doc.fileKey), doc.fileName);
  // Every sheet (a month per sheet is common), checked one after another: each opens where the last closed.
  const books = sheets.map((s) => readCashBook(s.rows)).filter((r) => r.rows.length);
  if (!books.length) {
    // Not a cash book but a payment register of both sides (Received / Paid, with a mode): read as payments, where
    // bank payments only match their bank lines and cash ones are entered.
    if (sheets.some((s) => readPaymentRecords(s.rows, 'mixed').records.length)) {
      const r = await fileRecords(firmId, doc, 'mixed');
      return { state: r.state, entries: r.entries, note: `Read as a payment register (received and paid) · ${r.note}` };
    }
    return hold(`The cash book's columns were not found: it needs ${readCashBook([]).missing}`);
  }

  const [cashAcct] = await withFirm(firmId, (tx) => tx.select().from(bankAccounts).where(and(eq(bankAccounts.firmId, firmId), eq(bankAccounts.clientId, doc.clientId), eq(bankAccounts.kind, 'cash'))).limit(1));
  // A cash balance the client only said in a message gives way to the cash book's own opening.
  const accountOpening = cashAcct && !cashAcct.openingFromMessage && (cashAcct.openingBalancePaise || cashAcct.openingDate) ? Number(cashAcct.openingBalancePaise) : null;
  let check = { closingPaise: accountOpening as number | null, problem: null as string | null };
  for (const [i, b] of books.entries()) {
    const c = cashBookChecks(b, i === 0 ? accountOpening : check.closingPaise);
    if (c.problem) return hold(`Cash book not entered${books.length > 1 ? ` (sheet ${i + 1})` : ''}: ${c.problem}. Send the corrected cash book`);
    check = { closingPaise: c.closingPaise, problem: null };
  }
  const read = { ...books[0]!, rows: books.flatMap((b) => b.rows) };

  const out = await withFirm(firmId, async (tx) => {
    await lockClient(tx, doc.clientId);
    const live = await tx
      .select({ id: transactions.id, documentId: transactions.documentId, direction: transactions.direction, amountPaise: transactions.amountPaise, txnAt: transactions.txnAt, payMode: transactions.payMode, accountId: transactions.accountId, source: transactions.source, transferId: transactions.transferId, billKind: transactions.billKind, partyName: transactions.partyName, bankLineId: transactions.bankLineId, narration: transactions.narration, remarks: transactions.remarks, reviewState: transactions.reviewState, validationFlags: transactions.validationFlags, extractionRaw: transactions.extractionRaw })
      .from(transactions)
      .where(and(eq(transactions.firmId, firmId), eq(transactions.clientId, doc.clientId), sql`${transactions.reviewState} not in ('rejected', 'duplicate')`));
    const isCash = (t: (typeof live)[number]) => t.payMode === 'cash' || (!!cashAcct && t.accountId === cashAcct.id);
    const used = new Set<string>();
    const seen = new Set<string>();
    let entries = 0, already = 0, transfers = 0;
    const held: string[] = [];
    for (const r of read.rows) {
      const at = new Date(`${r.date}T12:00:00+05:30`);
      const near = (t: (typeof live)[number], days: number) => !used.has(t.id) && t.amountPaise === r.amountPaise && !!t.txnAt && Math.abs(t.txnAt.getTime() - at.getTime()) <= days * DAY;
      const dup = `${r.date}|${r.direction}|${r.amountPaise}|${r.particulars.toLowerCase()}`;
      if (seen.has(dup)) { held.push(`row ${r.row}: the same entry (${r.date}, ${r.particulars}, ${rs(r.amountPaise)}) is in the book twice — not entered twice; if both are real, enter the second in Ledger`); continue; }
      seen.add(dup);
      if (r.transfer) {
        // Cash in from the bank = a bank withdrawal; cash out to the bank = a deposit. The statement gives it.
        const bank = live.find((t) => near(t, 2) && !isCash(t) && t.direction === (r.direction === 'in' ? 'outflow' : 'inflow'));
        if (bank) { used.add(bank.id); transfers++; continue; }
        held.push(`row ${r.row}: ${r.particulars} ${rs(r.amountPaise)} on ${r.date} — a bank ↔ cash transfer is taken from the bank statement; upload that statement`);
        continue;
      }
      // An entry that already reaches Books is preferred over one still waiting in Review for the same payment.
      const cands = live.filter((t) => near(t, 1) && isCash(t) && t.direction === (r.direction === 'in' ? 'inflow' : 'outflow'));
      const hit = cands.find((t) => t.reviewState !== 'needs_review') ?? cands[0];
      // Only an entry that reaches Books covers the row. One still waiting in Review (a handwritten petty voucher) does
      // not: the book's own typed row is entered, and the waiting slip is told it is this payment, so approving it later
      // is a "same payment" decision, never a second cash entry.
      const waiting = hit && hit.reviewState === 'needs_review' ? hit : null;
      if (hit && !waiting) { used.add(hit.id); already++; continue; }
      // An expense bill already in the Ledger whose payment mode was not printed (a hotel / courier slip): the cash
      // book row for the same party, amount and day is that bill paid in cash — the bill is marked paid in cash, not
      // a second cash payment entered. Party, amount and date must all agree (never the amount alone).
      const paidBill = !hit && r.direction === 'out' ? live.find((t) => near(t, 1) && t.source === 'bill' && t.billKind === 'expense' && t.direction === 'outflow'
        && !isCash(t) && !t.bankLineId && !t.transferId && (t.payMode == null || t.payMode === 'unknown') && t.reviewState !== 'needs_review'
        && namesParty(t.partyName, r.party, r.particulars)) : undefined;
      if (paidBill) {
        used.add(paidBill.id);
        await tx.update(transactions).set({ payMode: 'cash', accountId: cashAcct?.id ?? null, accountSource: 'auto', updatedAt: new Date() }).where(eq(transactions.id, paidBill.id));
        await tx.insert(auditLog).values({ firmId, actorUserId: null, action: 'transaction.explained', entity: 'transaction', entityId: paidBill.id, meta: { documentId: doc.id, row: r.row, payMode: 'cash', why: 'cash book row for this bill' } });
        paidBill.payMode = 'cash';
        already++;
        continue;
      }
      const against = r.purpose.match(/^(?:inv(?:oice)?|bill)\.?\s*(?:no\.?\s*)?([a-z0-9/-]+)$/i)?.[1] ?? null;
      const id = await insertEntry(tx, {
        firmId, clientId: doc.clientId, clientGroupId: null, captureId: null, documentId: doc.id, source: 'bill',
        reviewState: 'auto_approved', validationFlags: [], amountPaise: r.amountPaise, txnAt: at, txnStatus: 'success',
        direction: r.direction === 'in' ? 'inflow' : 'outflow', payMode: 'cash', accountId: cashAcct?.id ?? null, accountSource: 'auto',
        partyName: r.party, billNo: against, // the supplier's bill for it waits in Review: this pays that supplier, so approving the bill never counts it twice
        category: r.named ? 'cash_book_ledger' : r.party && waiting?.billKind === 'purchase' ? 'supplier' : 'cash_book', remarks: against ? null : r.purpose || null,
        narration: `${r.particulars} · from ${doc.fileName}`, fieldConfidence: { amount: 1, txn_datetime: 1 }, valueSources: { amount: 'printed', date: 'printed' }, modelUsed: 'cash book (no AI)',
      }, null);
      live.push({ id, documentId: doc.id, direction: r.direction === 'in' ? 'inflow' : 'outflow', amountPaise: r.amountPaise, txnAt: at, payMode: 'cash', accountId: cashAcct?.id ?? null, source: 'bill', transferId: null, narration: null, remarks: null, billKind: null, partyName: r.party, bankLineId: null, reviewState: 'auto_approved', validationFlags: [], extractionRaw: null });
      used.add(id);
      entries++;
      if (waiting) {
        used.add(waiting.id);
        const raw = (waiting.extractionRaw ?? {}) as Record<string, unknown>;
        const before = Array.isArray(raw.candidates) ? (raw.candidates as string[]) : [];
        await tx.update(transactions).set({
          validationFlags: [...new Set([...(waiting.validationFlags ?? []), FLAGS.POSSIBLE_SAME_PAYMENT])],
          extractionRaw: { ...raw, candidates: [...new Set([...before, id])] }, updatedAt: new Date(),
        }).where(eq(transactions.id, waiting.id));
      }
    }
    // The book's opening is the cash account's opening when it has none yet.
    let openingSet = false;
    if (cashAcct && read.openingPaise != null && accountOpening == null && read.rows[0]?.date) {
      await tx.update(bankAccounts).set({ openingBalancePaise: read.openingPaise, openingDate: read.rows[0].date, openingFromMessage: false }).where(eq(bankAccounts.id, cashAcct.id));
      openingSet = true;
    }
    await tx.insert(auditLog).values({ firmId, actorUserId: null, action: 'document.cash_book', entity: 'client_document', entityId: doc.id, meta: { entries, already, transfers, held: held.length, openingSet, run: randomUUID() } });
    return { entries, already, transfers, held, openingSet };
  });

  const opening = read.openingPaise ?? accountOpening;
  const note = [
    out.entries ? `${out.entries} cash entr${out.entries === 1 ? 'y' : 'ies'} made` : '',
    out.already ? `${out.already} already in the Ledger (not entered again)` : '',
    out.transfers ? `${out.transfers} bank ↔ cash transfer(s) already from the bank statement` : '',
    opening != null && check.closingPaise != null ? `cash ${rs(opening)} → ${rs(check.closingPaise)}` : 'no opening cash given: the below-zero check could not run',
    out.openingSet ? 'opening cash set on the Cash account' : '',
    out.held.length ? `${out.held.length} row(s) held — ${out.held.slice(0, 5).join('; ')}` : '',
  ].filter(Boolean).join(' · ');
  // Every row was already in the Ledger (the same book sent again): the file is a duplicate, nothing was entered.
  const duplicate = !out.entries && !out.transfers && !out.held.length && out.already > 0;
  await save({ entries: out.entries, note: duplicate ? `Duplicate: ${note}` : note, ...(duplicate ? { duplicates: out.already } : {}) });
  await scheduleBooksSync(firmId, doc.clientId, 'document');
  logger.info({ firmId, documentId: doc.id, entries: out.entries, held: out.held.length }, 'document: cash book');
  return { state: 'entered', entries: out.entries, note };
}
