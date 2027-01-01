/**
 * Client Documents → payment records: customer receipts, supplier payments, payment registers and advance lists
 * (Excel / CSV). Each row is one payment, settled on the party's account in Books — never income or expense:
 *
 * - The same payment already in the Ledger (a bank statement line, a WhatsApp screenshot, an earlier upload) is not
 *   entered again: the row explains it instead — the party, the invoice paid and whether it is an advance are put on
 *   that entry, and its Books voucher is posted again with them (a bank line once in Suspense moves to the party).
 *   Matched by UTR / reference, else by direction + amount within 3 days + the party (or a bank line naming nobody).
 * - A row that matches more than one entry is held (never guessed); a row missing its date, amount, party or side is
 *   held with exactly what is missing. Only those rows wait: the rest of the file goes through.
 * - A payment made through the bank (UPI / NEFT / cheque…) is never entered from the record: the bank statement line
 *   is the entry. Found on the statement → matched (explained). Not found and no statement covers that date yet →
 *   waiting (matched again when the statement arrives). Not found though the statement covers that date → held.
 * - Exception: a cheque the client gave (6-digit number) that a statement covering its date does not show is an
 *   unpresented cheque — entered on the bank that day; its later bank line is matched by the cheque number.
 * - Only a cash payment becomes a new Ledger entry, auto-approved: Books posts a Receipt / Payment on the party,
 *   bill-wise against the invoice it names, or as an advance.
 * - Excel / CSV lists are read by columns (no AI); a PDF / photo (payment advice, receipt, UPI screenshot) by the AI.
 * Safe to run again: rows already in the Ledger (from this file or matched before) are not entered twice.
 */
import { randomUUID } from 'node:crypto';
import { readSheets } from '@ledgerlens/core';
import { businessNameMatches } from '@ledgerlens/core/extraction/bill';
import { modeOf, readPaymentRecords, type PaymentRecord } from '@ledgerlens/core/payment-records';
import { isoOf, money, type FactsExtractor } from '@ledgerlens/core/doc-facts';
import { and, auditLog, bankAccounts, bankStatements, clientDocuments, eq, sql, transactions, withFirm } from '@ledgerlens/db';
import { bumpUsage, getObject, insertEntry, lockClient, logger, publish, scheduleBooksSync } from '@ledgerlens/server';
import { mimeOf } from './documents';
import { factsFor } from './doc-facts-reader';
import { readOnce } from './read-once';
import { proofInLedger } from './evidence';

export type RecordsKind = 'customer_payments' | 'supplier_payments' | 'advances' | 'mixed';
export const RECORD_KINDS = new Set<string>(['customer_payments', 'supplier_payments', 'advances']);

const DAY = 86_400_000;
const PAY_MODE = { cash: 'cash', upi: 'upi', cheque: 'cheque', bank: 'bank_transfer', card: 'card', unknown: 'unknown' } as const;
const normBill = (s: string | null | undefined) => (s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^0+/, '');
const payForOf = (r: PaymentRecord) => (r.advance ? `${r.side}_advance` : r.side) as string;

export interface RecordsOutcome { state: 'entered' | 'skipped'; entries: number; matched: number; held: number; pending?: number; note: string }

/** A PDF / photo's payments (read by the AI) in the same shape as a spreadsheet row. */
export function recordsFromFacts(payments: { date: string; party: string; amount: string; direction: string; mode: string; reference: string; against: string; advance: boolean }[], kind: RecordsKind): PaymentRecord[] {
  return payments.map((p, i) => {
    const side = p.direction === 'received' ? 'customer' : p.direction === 'paid' ? 'supplier' : kind === 'customer_payments' ? 'customer' : kind === 'supplier_payments' ? 'supplier' : null;
    const amountPaise = money(p.amount);
    const date = isoOf(p.date);
    const ref = p.reference.trim() || null;
    const missing = [!date && 'date', !amountPaise && 'amount', !p.party.trim() && 'party', !side && 'whether it was received or paid'].filter(Boolean) as string[];
    return { row: i + 1, date, party: p.party.trim(), amountPaise: amountPaise ? Math.abs(amountPaise) : null, side, advance: p.advance || kind === 'advances' && /advance/i.test(p.against), mode: modeOf(p.mode, ref), ref, against: p.against.trim() || null, note: '', missing };
  });
}

export async function fileRecords(firmId: string, doc: typeof clientDocuments.$inferSelect, kind: RecordsKind, deps: { facts?: FactsExtractor } = {}): Promise<RecordsOutcome> {
  const save = async (result: NonNullable<typeof doc.result>) => {
    await withFirm(firmId, (tx) => tx.update(clientDocuments).set({ result }).where(eq(clientDocuments.id, doc.id)));
    await publish(firmId, { type: 'document', clientId: doc.clientId, documentId: doc.id, status: 'sorted' });
  };
  const mime = mimeOf(doc.fileName, doc.mime);
  let read: { records: PaymentRecord[] } | undefined;
  if (/spreadsheet|excel|csv|text\/plain/.test(mime) || /\.(xlsx|csv)$/i.test(doc.fileName)) {
    const sheets = await readSheets(await getObject(doc.fileKey), doc.fileName);
    read = sheets.map((s) => readPaymentRecords(s.rows, kind)).find((r) => r.records.length);
  } else if (/^(application\/pdf|image\/(jpeg|png|webp|gif))$/.test(mime)) {
    // The first reading already says the amount, the party and the day: a payment the Ledger has needs no second one.
    const known = await proofInLedger(firmId, doc);
    if (known) {
      const note = known.repeated ? 'The same payment proof was sent before: its payment is in the Ledger already, nothing entered' : 'Matched to the payment already in the Ledger (same amount, party and date): nothing entered';
      await save({ note, proofOf: known.entryId, ...(known.repeated ? { entries: 0, duplicates: 1 } : { entries: 0, matched: 1, filed: 'matched' as const }) });
      return { state: 'entered', entries: 0, matched: 1, held: 0, note };
    }
    const fx = deps.facts ?? (await factsFor(firmId));
    if (!fx) {
      const note = 'No AI key (Settings → API keys): this payment proof was not read';
      await save({ note, held: true });
      return { state: 'skipped', entries: 0, matched: 0, held: 0, note };
    }
    // Read once: a retry, "Try again", a re-upload or the same file sent on WhatsApp reuses the saved read.
    const got = await readOnce({ firmId, clientId: doc.clientId, sha256: doc.sha256, kind: 'facts:payment' }, async () => fx.read('payment', { file: await getObject(doc.fileKey), mime }));
    if (got.costMicroUsd) await withFirm(firmId, (tx) => bumpUsage(tx, firmId, { sonnet: 1, costMicroUsd: got.costMicroUsd }, { documentId: doc.id }));
    const records = recordsFromFacts(got.facts.payments, kind);
    read = records.length ? { records } : undefined;
    if (!read) {
      const note = 'No payment could be read on this file — send a clearer copy';
      await save({ note, held: true });
      return { state: 'skipped', entries: 0, matched: 0, held: 0, note };
    }
  } else {
    const note = 'Payment records are read from Excel / CSV, PDF or a photo: upload it in one of those';
    await save({ note, held: true });
    return { state: 'skipped', entries: 0, matched: 0, held: 0, note };
  }
  if (!read) {
    const note = `The payment list's columns were not found: it needs ${readPaymentRecords([], kind).missing}`;
    await save({ note, held: true });
    return { state: 'skipped', entries: 0, matched: 0, held: 0, note };
  }

  const out = await withFirm(firmId, async (tx) => {
    await lockClient(tx, doc.clientId);
    const accts = await tx.select({ id: bankAccounts.id, kind: bankAccounts.kind }).from(bankAccounts).where(and(eq(bankAccounts.firmId, firmId), eq(bankAccounts.clientId, doc.clientId)));
    const cash = accts.find((a) => a.kind === 'cash')?.id ?? null;
    const banks = accts.filter((a) => a.kind === 'bank');
    const live = await tx
      .select({
        id: transactions.id, documentId: transactions.documentId, utr: transactions.utr, direction: transactions.direction, amountPaise: transactions.amountPaise,
        txnAt: transactions.txnAt, source: transactions.source, billKind: transactions.billKind, billNo: transactions.billNo, category: transactions.category, payMode: transactions.payMode,
        party: sql<string | null>`coalesce(${transactions.partyName}, case when ${transactions.direction} = 'inflow' then ${transactions.payerName} else ${transactions.payeeName} end)`,
        partyName: transactions.partyName, narration: transactions.narration,
      })
      .from(transactions)
      .where(and(eq(transactions.firmId, firmId), eq(transactions.clientId, doc.clientId), sql`${transactions.reviewState} not in ('rejected', 'duplicate')`));
    // Which days a bank statement of this client already covers (read, or waiting to be linked to its account).
    const stmts = await tx.select({ from: bankStatements.periodStart, to: bankStatements.periodEnd, status: bankStatements.parseStatus }).from(bankStatements)
      .where(and(eq(bankStatements.firmId, firmId), eq(bankStatements.clientId, doc.clientId), eq(bankStatements.parseStatus, 'parsed')));
    // Covered only once the statement's lines are Ledger entries (they are entered a little after it is read).
    const lineTimes = live.filter((t) => t.source === 'statement' && t.txnAt).map((t) => t.txnAt!.getTime());
    const covered = (at: Date) => stmts.some((s) => s.from && s.to && at.getTime() >= s.from.getTime() - DAY && at.getTime() <= s.to.getTime() + DAY
      && lineTimes.some((x) => x >= s.from!.getTime() - DAY && x <= s.to!.getTime() + DAY));
    const used = new Set<string>();
    let entries = 0, matched = 0, pending = 0;
    const held: string[] = [];

    for (const r of read.records) {
      if (r.missing.length) { held.push(`row ${r.row}: ${r.missing.join(', ')} not given`); continue; }
      const direction = r.side === 'customer' ? 'inflow' : 'outflow';
      const at = new Date(`${r.date}T12:00:00+05:30`);
      const utr = r.ref && /^\d{12}$/.test(r.ref) ? r.ref : null;
      // 1. The same payment already in the Ledger?
      const byRef = utr ? live.filter((t) => t.utr === utr) : [];
      const near = byRef.length ? byRef : live.filter((t) =>
        !used.has(t.id) && t.direction === direction
        // an expense bill already posts its own payment: the register row for it is that payment; so does an invoice
        // printed as paid in cash (a cash sale / purchase) — the cash row naming that invoice is the same money
        // (also when the list prints no mode at all: the invoice number, party, amount and date all agree)
        && (!t.billKind || (t.billKind === 'expense' && businessNameMatches(t.party, r.party))
          || ((t.billKind === 'sale' || t.billKind === 'purchase') && t.payMode === 'cash' && (r.mode === 'cash' || r.mode === 'unknown') && !!r.against && normBill(t.billNo) === normBill(r.against) && businessNameMatches(t.party, r.party)))
        && t.amountPaise === r.amountPaise && t.txnAt &&
        Math.abs(t.txnAt.getTime() - at.getTime()) <= 3 * DAY &&
        (businessNameMatches(t.party, r.party) || (t.source === 'statement' && !t.partyName)
          // a cash-book / bill line that names the party only in its particulars ("Cash sale — Sri Murugan Traders")
          || (!t.partyName && !!t.narration && t.narration.toLowerCase().includes(r.party.toLowerCase().replace(/\b(pvt|private|ltd|limited|llp)\b\.?/g, '').trim()))));
      if (near.length > 1) {
        const best = Math.min(...near.map((t) => Math.abs(t.txnAt!.getTime() - at.getTime())));
        const closest = near.filter((t) => Math.abs(t.txnAt!.getTime() - at.getTime()) === best);
        // a bill and its bank line on the same day are one payment: the bank line is the one the register explains
        // the row names its bill: the entry that is that bill is the one
        const named = r.against ? closest.filter((t) => normBill(t.billNo) === normBill(r.against)) : [];
        if (closest.length > 1 && named.length === 1) closest.splice(0, closest.length, named[0]!);
        if (closest.length > 1 && closest.filter((t) => !t.billKind).length === 1) closest.splice(0, closest.length, closest.find((t) => !t.billKind)!);
        if (closest.length > 1) { held.push(`row ${r.row}: ${r.party} ${r.date} matches ${closest.length} entries already in the Ledger — pick the right one in Ledger`); continue; }
        near.splice(0, near.length, closest[0]!);
      }
      const hit = near[0];
      if (hit) {
        used.add(hit.id);
        if (hit.documentId === doc.id) { matched++; continue; } // entered from this file before
        if (hit.partyName && !businessNameMatches(hit.partyName, r.party)) {
          held.push(`row ${r.row}: the Ledger entry for this payment names ${hit.partyName}, the file says ${r.party} — not changed`);
          continue;
        }
        const set: Partial<typeof transactions.$inferInsert> = { updatedAt: new Date() };
        if (!hit.partyName) set.partyName = r.party;
        if (!hit.category && !hit.billKind) set.category = payForOf(r); // a bill keeps its own accounting
        // Its bill number goes on the payment only when no other Ledger entry is that bill already (the bill itself
        // was entered from its own copy): one bill number, one entry.
        if (!hit.billKind && !hit.billNo && r.against && !live.some((t) => t.id !== hit.id && normBill(t.billNo) === normBill(r.against) && businessNameMatches(t.party, r.party))) set.billNo = r.against;
        if (Object.keys(set).length > 1) {
          // One bill number, one entry: should another entry already be that bill (the database refuses a second
          // one), the payment is explained without the number instead of the whole file failing.
          try {
            await tx.transaction((sp) => sp.update(transactions).set(set).where(eq(transactions.id, hit.id)));
          } catch (err) {
            if (!set.billNo || !/23505|unique|duplicate key/i.test(`${(err as { code?: string }).code ?? ''} ${(err as { cause?: { code?: string } }).cause?.code ?? ''} ${(err as Error).message}`)) throw err;
            delete set.billNo;
            if (Object.keys(set).length > 1) await tx.update(transactions).set(set).where(eq(transactions.id, hit.id));
          }
          await tx.insert(auditLog).values({ firmId, actorUserId: null, action: 'transaction.explained', entity: 'transaction', entityId: hit.id, meta: { documentId: doc.id, row: r.row, ...set, updatedAt: undefined } });
        }
        matched++;
        continue;
      }
      // 2. Not in the Ledger. A bank payment waits for (or is missing from) the bank statement: never entered here.
      // A cheque the client gave (its 6-digit number printed) that the statement covering that day does not show yet:
      // an unpresented cheque. It is in the books from the day it was given (Dr party / Cr bank) and the bank line,
      // when it comes, is matched to it by the cheque number (never entered twice).
      const chequeNo = r.mode === 'cheque' && r.side === 'supplier' && !r.advance && banks.length === 1 && r.ref && /^\d{6}$/.test(r.ref.trim()) ? r.ref.trim() : null;
      if (r.mode !== 'cash' && !(chequeNo && covered(at))) {
        if (!covered(at)) { pending++; continue; }
        held.push(`row ${r.row}: ${r.party} ${r.date} ₹${((r.amountPaise ?? 0) / 100).toFixed(2)} is not on the bank statement for that date — check the amount / date, or say if it was paid in cash`);
        continue;
      }
      // 3. A cash payment (or an unpresented cheque, above): one Ledger entry on the party.
      const accountId = r.mode === 'cash' ? cash : banks.length === 1 ? banks[0]!.id : null;
      const id = await insertEntry(tx, {
        firmId, clientId: doc.clientId, clientGroupId: null, captureId: null, documentId: doc.id, source: 'bill',
        reviewState: 'auto_approved', validationFlags: [], amountPaise: r.amountPaise, txnAt: at, txnStatus: 'success', direction,
        payMode: PAY_MODE[r.mode], accountId, accountSource: 'auto', utr, partyName: r.party, billNo: r.against, category: payForOf(r),
        narration: [r.advance ? 'Advance' : '', chequeNo ? `Cheque ${chequeNo} given, not yet presented in the bank` : '', r.note, r.ref && !utr && !chequeNo ? `Ref ${r.ref}` : '', `from ${doc.fileName}`].filter(Boolean).join(' · '),
        ...(chequeNo ? { extractionRaw: { chequeNo } } : {}),
        fieldConfidence: { amount: 1, txn_datetime: 1 }, valueSources: { amount: 'printed', date: 'printed' }, modelUsed: 'payment list (no AI)',
      }, null);
      live.push({ id, documentId: doc.id, utr, direction, amountPaise: r.amountPaise, txnAt: at, source: 'bill', billKind: null, billNo: r.against, category: payForOf(r), party: r.party, partyName: r.party, narration: null, payMode: PAY_MODE[r.mode] });
      used.add(id);
      entries++;
    }
    await tx.insert(auditLog).values({ firmId, actorUserId: null, action: 'document.payments', entity: 'client_document', entityId: doc.id, meta: { kind, entries, matched, pending, held: held.length, run: randomUUID() } });
    return { entries, matched, pending, held };
  });

  const note = [
    out.entries ? `${out.entries} payment(s) entered` : '',
    out.matched ? `${out.matched} matched to the Ledger (explained there, not entered again)` : '',
    out.pending ? `${out.pending} waiting for the bank statement of that date (matched when it arrives)` : '',
    out.held.length ? `${out.held.length} row(s) held — ${out.held.slice(0, 5).join('; ')}` : '',
  ].filter(Boolean).join(' · ') || 'No payments found on this file';
  await save({
    entries: out.entries, matched: out.matched, note,
    ...(out.held.length ? { held: true } : out.pending ? { pending: true } : !out.entries && out.matched ? { filed: 'matched' as const } : {}),
  });
  await scheduleBooksSync(firmId, doc.clientId, 'document');
  logger.info({ firmId, documentId: doc.id, kind, entries: out.entries, matched: out.matched, held: out.held.length }, 'document: payment records');
  return { state: 'entered', entries: out.entries, matched: out.matched, held: out.held.length, pending: out.pending, note };
}
