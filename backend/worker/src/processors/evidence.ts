/**
 * What the Ledger already holds used as evidence for a paper that is waiting — no second reading by the AI and no
 * guess: each rule needs the amount, the party and the day to agree, and exactly one entry to fit.
 *
 * - proofInLedger: a payment proof (advice, receipt, UPI screenshot) whose first reading names one amount, its party and
 *   its day, when that payment is already in the Ledger and explained. It is filed against that entry.
 * - settleOpeningLiabilities: an unexplained bank payment of exactly a liability the books opened with, once the same
 *   payee (same UPI id) is known from a later bill to be one the client has expense bills from. Only suggested on the
 *   bank line: a person confirms it before anything is posted.
 * - settleBillSides: a supplier's bill that prints no buyer, held because its side was not certain, once the client's own
 *   cash book / bank shows the client paid that supplier that amount at that time.
 */
import { businessNameMatches } from '@ledgerlens/core/extraction/bill';
import { isoOf, money } from '@ledgerlens/core/doc-facts';
import { FLAG_META, FLAGS, type FlagCode } from '@ledgerlens/core/validate';
import { and, auditLog, clientDocuments, documentReads, eq, isNull, sql, transactions, withFirm } from '@ledgerlens/db';
import { lockClient, logger, scheduleBooksSync } from '@ledgerlens/server';
import { settleByCashBook } from './cash-book';

type Doc = typeof clientDocuments.$inferSelect;
const DAY = 86_400_000;
const OPENINGS_MODULE = '@ledgerlens/modules/data-entry/server/autoOpenings';
const live = sql`${transactions.reviewState} in ('auto_approved', 'approved')`;

/** The one amount a summary states ("₹1,32,160.00", "Rs 17,200"); null when it states none, or different ones. */
export function oneAmount(text: string): number | null {
  const all = [...text.matchAll(/(?:₹|\brs\.?|\binr)\s*(\d[\d,]*(?:\.\d{1,2})?)/gi)].map((m) => money(m[1]!)).filter((n): n is number => !!n);
  return new Set(all).size === 1 ? all[0]! : null;
}
/** The one day a sorted document is of; null for a range or an unreadable one. */
export function oneDay(period: string | null | undefined): string | null {
  const p = (period ?? '').replace(/,?\s*\d{1,2}:\d{2}(\s*[ap]m)?/i, '').replace(/\b(\d{1,2})(st|nd|rd|th)\b/gi, '$1').trim();
  return !p || /\bto\b|–|—/.test(p) ? null : isoOf(p);
}

export interface ProofMatch { entryId: string; repeated: boolean }

export async function proofInLedger(firmId: string, doc: Pick<Doc, 'id' | 'clientId' | 'party' | 'period' | 'summary' | 'fileName' | 'docType'>): Promise<ProofMatch | null> {
  if (/\.(xlsx|xls|csv|txt)$/i.test(doc.fileName)) return null; // a list: its rows are read one by one
  const amountPaise = oneAmount(doc.summary ?? ''), day = oneDay(doc.period);
  const party = (doc.party ?? '').trim();
  if (!amountPaise || !day || !party || /;/.test(party)) return null;
  const at = new Date(`${day}T12:00:00+05:30`).getTime();
  // A bank reference printed on both says it is the same payment, however the two write the name.
  const refs = (doc.summary ?? '').toUpperCase().match(/\b(?=(?:[A-Z]*\d){9})[A-Z0-9]{12,22}\b/g) ?? [];
  return withFirm(firmId, async (tx) => {
    const same = await tx.select({ id: transactions.id, partyName: transactions.partyName, billKind: transactions.billKind, category: transactions.category, txnAt: transactions.txnAt, narration: transactions.narration, utr: transactions.utr })
      .from(transactions).where(and(eq(transactions.firmId, firmId), eq(transactions.clientId, doc.clientId), eq(transactions.amountPaise, amountPaise), live));
    // Money that moved (or an expense bill that carries its own payment); a sale or purchase bill is not a payment.
    const paid = same.filter((t) => t.txnAt && Math.abs(t.txnAt.getTime() - at) <= 3 * DAY && (!t.billKind || t.billKind === 'expense'));
    const hit = paid.filter((t) => businessNameMatches(t.partyName, party) || refs.some((r) => `${t.narration ?? ''} ${t.utr ?? ''}`.toUpperCase().includes(r)));
    // Another entry of that amount and time that names nobody could be this payment too: read the proof in full.
    if (hit.length !== 1 || paid.some((t) => t !== hit[0] && !t.partyName)) return null;
    const entryId = hit[0]!.id;
    const [before] = await tx.select({ id: clientDocuments.id }).from(clientDocuments)
      .where(and(eq(clientDocuments.firmId, firmId), eq(clientDocuments.clientId, doc.clientId), sql`${clientDocuments.id} <> ${doc.id}`, sql`${clientDocuments.docType} is not distinct from ${doc.docType}`,
        sql`${clientDocuments.result} ->> 'proofOf' = ${entryId}`)).limit(1);
    return { entryId, repeated: !!before };
  });
}

const upiId = (narration: string | null) => /[a-z0-9][a-z0-9._-]*@[a-z]{2,}/i.exec(narration ?? '')?.[0]!.toLowerCase() ?? null;

export async function settleOpeningLiabilities(firmId: string, clientId: string): Promise<number> {
  const mod = (await import(OPENINGS_MODULE)) as { openingLiabilitiesOf(f: string, c: string, a: number): Promise<string[]>; openingStillOwed(f: string, c: string, ledger: string): Promise<{ paise: number; since: string | null }> };
  const all = await withFirm(firmId, (tx) => tx.select({ id: transactions.id, amountPaise: transactions.amountPaise, txnAt: transactions.txnAt, narration: transactions.narration, partyName: transactions.partyName,
    category: transactions.category, source: transactions.source, billKind: transactions.billKind, direction: transactions.direction, remarks: transactions.remarks, reviewedBy: transactions.reviewedBy })
    .from(transactions).where(and(eq(transactions.firmId, firmId), eq(transactions.clientId, clientId), live)));
  const asked = all.filter((t) => t.source === 'statement' && t.direction === 'outflow' && !t.partyName && !t.category && !t.billKind && !t.reviewedBy && t.remarks?.startsWith('Same amount as the opening ') && t.txnAt && t.amountPaise);
  let done = 0;
  for (const t of asked) {
    const payee = upiId(t.narration);
    if (!payee) continue;
    // Who the same UPI id is, from its other payments — and that the client books expense bills from them.
    const names = new Set(all.filter((x) => x.id !== t.id && x.partyName && upiId(x.narration) === payee).map((x) => x.partyName!));
    if (names.size !== 1) continue;
    const party = [...names][0]!;
    const bills = all.filter((x) => x.billKind === 'expense' && businessNameMatches(x.partyName, party));
    if (!bills.length || bills.some((b) => b.amountPaise === t.amountPaise)) continue; // a bill of that amount is what it paid
    const ledgers = await mod.openingLiabilitiesOf(firmId, clientId, t.amountPaise!);
    if (ledgers.length !== 1) continue;
    const owed = await mod.openingStillOwed(firmId, clientId, ledgers[0]!);
    const age = owed.since ? t.txnAt!.getTime() - Date.parse(owed.since) : Infinity;
    if (owed.paise !== t.amountPaise || age < -DAY || age > 92 * DAY) continue;
    if (asked.some((x) => x.id !== t.id && x.amountPaise === t.amountPaise)) continue; // two payments could be it
    // Billed before the books began: no bill of this payee between the opening and this payment.
    if (bills.some((b) => b.txnAt && b.txnAt.getTime() <= t.txnAt!.getTime())) continue;
    await withFirm(firmId, async (tx) => {
      // Only a suggestion: the bank line stays pending (no entry, no voucher) until a person confirms it.
      await tx.update(transactions).set({ remarks: `Looks like it pays the opening ${ledgers[0]}: the same amount, to ${party}, whose first bill in these books is later. Confirm it to post`, updatedAt: new Date() })
        .where(and(eq(transactions.id, t.id), isNull(transactions.reviewedBy)));
      await tx.insert(auditLog).values({ firmId, actorUserId: null, action: 'transaction.suggested', entity: 'transaction', entityId: t.id, meta: { opening: ledgers[0], party, payee } });
    });
    done++;
  }
  return done;
}

export async function settleBillSides(firmId: string, clientId: string): Promise<number> {
  const done = await withFirm(firmId, async (tx) => {
    const held = await tx.select({ t: transactions, sha: clientDocuments.sha256, type: clientDocuments.docType, source: clientDocuments.typeSource, sure: clientDocuments.confidence })
      .from(transactions).innerJoin(clientDocuments, eq(clientDocuments.id, transactions.documentId))
      .where(and(eq(transactions.firmId, firmId), eq(transactions.clientId, clientId), eq(transactions.reviewState, 'needs_review'), eq(transactions.billKind, 'purchase'), isNull(transactions.reviewedBy),
        sql`${transactions.validationFlags} @> array['INVOICE_SIDE_UNCLEAR']::text[]`));
    if (!held.length) return 0;
    await lockClient(tx, clientId);
    let n = 0;
    for (const { t, sha, type, source, sure } of held) {
      if (type !== 'purchase_bill' || (source !== 'person' && Number(sure ?? 0) < 0.75) || !t.partyName || !t.amountPaise || !t.txnAt || !sha) continue;
      // Any other doubt stays a person's: only the side and "this may be that payment" are answered by the payment itself.
      const settled = new Set<string>([FLAGS.INVOICE_SIDE_UNCLEAR, FLAGS.POSSIBLE_SAME_PAYMENT]);
      const flags = (t.validationFlags ?? []).filter((f) => !settled.has(f));
      if (flags.some((f) => FLAG_META[f as FlagCode]?.severity === 'critical')) continue;
      // Made out to nobody (a counter bill). One that names another buyer is not this client's: it keeps waiting.
      const [read] = await tx.select({ result: documentReads.result }).from(documentReads).where(and(eq(documentReads.firmId, firmId), eq(documentReads.sha256, sha), eq(documentReads.kind, 'invoices'))).limit(1);
      const inv = ((read?.result as { invoices?: { invoice_no: string; buyer_name: string; buyer_gstin: string }[] } | undefined)?.invoices ?? []).filter((i) => i.invoice_no.trim() === (t.billNo ?? ''));
      if (inv.length !== 1 || inv[0]!.buyer_name.trim() || inv[0]!.buyer_gstin.trim()) continue;
      const paid = await tx.select({ id: transactions.id, partyName: transactions.partyName, narration: transactions.narration }).from(transactions)
        .where(and(eq(transactions.firmId, firmId), eq(transactions.clientId, clientId), isNull(transactions.billKind), eq(transactions.direction, 'outflow'), eq(transactions.amountPaise, t.amountPaise), live,
          sql`abs(extract(epoch from (${transactions.txnAt} - ${t.txnAt.toISOString()}::timestamptz))) <= ${3 * 86_400}`));
      const hit = paid.filter((p) => businessNameMatches(p.partyName, t.partyName!));
      if (hit.length !== 1 || paid.length !== 1) continue;
      await tx.update(transactions).set({ reviewState: 'auto_approved', validationFlags: flags, payMode: 'unknown', remarks: 'The client paid this supplier this amount on that day, so it is the client\'s purchase', updatedAt: new Date() }).where(eq(transactions.id, t.id));
      await settleByCashBook(tx, firmId, clientId, { id: t.id, amountPaise: t.amountPaise, txnAt: t.txnAt, partyName: t.partyName, direction: t.direction as 'outflow', billKind: t.billKind, payMode: 'unknown', documentId: t.documentId! });
      await tx.insert(auditLog).values({ firmId, actorUserId: null, action: 'transaction.explained', entity: 'transaction', entityId: t.id, meta: { paidBy: hit[0]!.id, why: 'the payment shows the client bought it' } });
      n++;
    }
    return n;
  });
  if (done) { await scheduleBooksSync(firmId, clientId, 'bill side settled'); logger.info({ firmId, clientId, done }, 'bills: side settled by the payment'); }
  return done;
}
