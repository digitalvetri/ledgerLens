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
import { and, auditLog, bankAccounts, clientDocuments, eq, sql, transactions, withFirm } from '@ledgerlens/db';
import { getObject, insertEntry, logger, publish, scheduleBooksSync } from '@ledgerlens/server';
import { mimeOf } from './documents';
import { readPaymentRecords } from '@ledgerlens/core/payment-records';
import { fileRecords } from './payment-records';

const DAY = 86_400_000;
const rs = (p: number) => `₹${(p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`;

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
  const accountOpening = cashAcct && (cashAcct.openingBalancePaise || cashAcct.openingDate) ? Number(cashAcct.openingBalancePaise) : null;
  let check = { closingPaise: accountOpening as number | null, problem: null as string | null };
  for (const [i, b] of books.entries()) {
    const c = cashBookChecks(b, i === 0 ? accountOpening : check.closingPaise);
    if (c.problem) return hold(`Cash book not entered${books.length > 1 ? ` (sheet ${i + 1})` : ''}: ${c.problem}. Send the corrected cash book`);
    check = { closingPaise: c.closingPaise, problem: null };
  }
  const read = { ...books[0]!, rows: books.flatMap((b) => b.rows) };

  const out = await withFirm(firmId, async (tx) => {
    const live = await tx
      .select({ id: transactions.id, documentId: transactions.documentId, direction: transactions.direction, amountPaise: transactions.amountPaise, txnAt: transactions.txnAt, payMode: transactions.payMode, accountId: transactions.accountId, source: transactions.source, transferId: transactions.transferId, narration: transactions.narration, remarks: transactions.remarks })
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
      const hit = live.find((t) => near(t, 1) && isCash(t) && t.direction === (r.direction === 'in' ? 'inflow' : 'outflow'));
      if (hit) { used.add(hit.id); already++; continue; }
      const against = r.purpose.match(/^(?:inv(?:oice)?|bill)\.?\s*(?:no\.?\s*)?([a-z0-9/-]+)$/i)?.[1] ?? null;
      const id = await insertEntry(tx, {
        firmId, clientId: doc.clientId, clientGroupId: null, captureId: null, documentId: doc.id, source: 'bill',
        reviewState: 'auto_approved', validationFlags: [], amountPaise: r.amountPaise, txnAt: at, txnStatus: 'success',
        direction: r.direction === 'in' ? 'inflow' : 'outflow', payMode: 'cash', accountId: cashAcct?.id ?? null, accountSource: 'auto',
        partyName: r.party, billNo: against, category: r.named ? 'cash_book_ledger' : 'cash_book', remarks: against ? null : r.purpose || null,
        narration: `${r.particulars} · from ${doc.fileName}`, fieldConfidence: { amount: 1, txn_datetime: 1 }, valueSources: { amount: 'printed', date: 'printed' }, modelUsed: 'cash book (no AI)',
      }, null);
      live.push({ id, documentId: doc.id, direction: r.direction === 'in' ? 'inflow' : 'outflow', amountPaise: r.amountPaise, txnAt: at, payMode: 'cash', accountId: cashAcct?.id ?? null, source: 'bill', transferId: null, narration: null, remarks: null });
      used.add(id);
      entries++;
    }
    // The book's opening is the cash account's opening when it has none yet.
    let openingSet = false;
    if (cashAcct && read.openingPaise != null && accountOpening == null && read.rows[0]?.date) {
      await tx.update(bankAccounts).set({ openingBalancePaise: read.openingPaise, openingDate: read.rows[0].date }).where(eq(bankAccounts.id, cashAcct.id));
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
  await save({ entries: out.entries, note });
  await scheduleBooksSync(firmId, doc.clientId, 'document');
  logger.info({ firmId, documentId: doc.id, entries: out.entries, held: out.held.length }, 'document: cash book');
  return { state: 'entered', entries: out.entries, note };
}
