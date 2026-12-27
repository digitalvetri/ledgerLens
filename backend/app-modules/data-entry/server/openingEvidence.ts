/**
 * Where an opening balance in Books came from. Only a figure Books took by itself from a bank statement may give way to
 * an opening sheet; whatever a person typed, imported or confirmed never does. Functions run inside Books' own
 * transaction (inBooks, or a request). Nothing here writes.
 */
import { and, auditLog, clientDocuments, eq, inArray, isNotNull, or, sql } from '@ledgerlens/db';
import { bankLedgerFor, bankOpenings } from './autoBooks';
import { currentCtx, rawTx } from './lib/prisma';

/** Written once for every opening sheet that was set: the document, its date and every balance. */
export const OPENINGS_SET = 'company.openings_set';
export interface SetRow { ledger: string; paise: number; type: 'dr' | 'cr' }
export interface BooksLedger { id: string; name: string; group: string; signed: number }
export const signedOf = (r: { paise: number; type: string }) => (r.type === 'cr' ? -r.paise : r.paise);

/** A bank's own name, without its number and the words around it: "HDFC Bank A/c XX4417" → "hdfc bank". */
export const bankWords = (name: string) => name.toLowerCase().replace(/\ba\/?c\b|\b(account|acct|no|current|savings|ca|sb|ltd|limited)\b/g, ' ').replace(/\b[x*]*\d+\b|\bx{2,}\b|\*+/g, ' ').replace(/[^a-z]+/g, ' ').trim();
export const hasNumber = (name: string) => /\d{4}\D*$/.test(name);

/** The openings a client's own papers set, by ledger name (lower case): a statement never writes over them. */
export async function paperOpeningsCtx(clientId: string, companyId: string): Promise<Map<string, { signed: number; asOf: string | null; from: string }>> {
  const { firmId } = currentCtx(), out = new Map<string, { signed: number; asOf: string | null; from: string }>();
  const docs = await rawTx().select({ id: clientDocuments.id, fileName: clientDocuments.fileName, result: clientDocuments.result }).from(clientDocuments)
    .where(and(eq(clientDocuments.firmId, firmId), eq(clientDocuments.clientId, clientId), sql`${clientDocuments.result} ? 'opening'`));
  for (const d of docs) for (const r of d.result?.opening?.rows ?? []) out.set(r.ledger.toLowerCase(), { signed: signedOf(r), asOf: d.result?.balances?.asOf ?? null, from: d.fileName });
  const logs = await rawTx().select({ meta: auditLog.meta }).from(auditLog)
    .where(and(eq(auditLog.firmId, firmId), eq(auditLog.entity, 'company'), eq(auditLog.entityId, companyId), eq(auditLog.action, OPENINGS_SET))).orderBy(auditLog.createdAt);
  for (const l of logs) {
    const a = (l.meta as { after?: { rows?: SetRow[]; asOf?: string; file?: string | null } } | null)?.after;
    for (const r of a?.rows ?? []) out.set(r.ledger.toLowerCase(), { signed: signedOf(r), asOf: a?.asOf ?? null, from: a?.file ?? 'an earlier opening sheet' });
  }
  return out;
}

/** Ledgers whose opening a person typed, imported or confirmed (as the audit log tells). */
async function personSetCtx(companyId: string, ledgerIds: string[]): Promise<Set<string>> {
  if (!ledgerIds.length) return new Set();
  const rows = await rawTx().select({ action: auditLog.action, id: auditLog.entityId, meta: auditLog.meta }).from(auditLog)
    .where(and(eq(auditLog.firmId, currentCtx().firmId), isNotNull(auditLog.actorUserId), or(
      and(eq(auditLog.entity, 'TallyLedger'), inArray(auditLog.entityId, ledgerIds), inArray(auditLog.action, ['tally.ledger_created', 'tally.ledger_updated'])),
      and(eq(auditLog.entity, 'TallyCompany'), eq(auditLog.entityId, companyId), inArray(auditLog.action, ['tally.data_imported', 'tally.company_updated'])),
    )));
  const out = new Set<string>();
  for (const r of rows) {
    const { before, after } = (r.meta ?? {}) as { before?: Record<string, unknown>; after?: Record<string, unknown> };
    // An edit logged before the opening was kept in the log could have been of the opening: it counts as one.
    if (r.action === 'tally.ledger_updated' && after?.opening_given !== false) out.add(r.id!);
    if (r.action === 'tally.ledger_created' && Number(after?.opening_balance_paise ?? 0)) out.add(r.id!);
    // Openings imported from a file, or confirmed while moving the start date: every one of them.
    if ((r.action === 'tally.data_imported' && (after?.entity === 'opening_balances' || after?.entity === 'ledgers'))
      || (r.action === 'tally.company_updated' && !!before?.books_begin_from && before.books_begin_from !== after?.books_begin_from)) return new Set(ledgerIds);
  }
  return out;
}

/** Bank ledgers whose opening is only what Books took from a bank statement, with the day that figure really belongs to. */
export async function inferredBankOpeningsCtx(clientId: string, companyId: string, ledgers: BooksLedger[]): Promise<Map<string, { signed: number; day: string | null }>> {
  const books = new Map(ledgers.map((l) => [l.name.toLowerCase(), { name: l.name, under: l.group }]));
  const paper = await paperOpeningsCtx(clientId, companyId);
  const hits = new Map<string, { id: string; signed: number; day: string | null }>();
  for (const b of await bankOpenings(rawTx(), currentCtx().firmId, clientId)) {
    if (b.byPerson) continue;
    const key = bankLedgerFor(b.name, books, b.last4).toLowerCase();
    const l = ledgers.find((x) => x.name.toLowerCase() === key);
    const from = l?.signed ? b.statements.find((s) => s.paise === l.signed) : undefined;
    if (l && from && paper.get(key)?.signed !== l.signed) hits.set(key, { id: l.id, signed: l.signed, day: from.day });
  }
  const person = await personSetCtx(companyId, [...hits.values()].map((h) => h.id));
  return new Map([...hits].filter(([, h]) => !person.has(h.id)).map(([k, h]) => [k, { signed: h.signed, day: h.day }]));
}

/** Ledger entries and bank lines dated before a day: Books starting then would leave them out. */
export async function entriesBeforeCtx(clientId: string, day: string): Promise<number> {
  const res = await rawTx().execute(sql`select count(*)::int as n from transactions t where t.firm_id = ${currentCtx().firmId} and t.client_id = ${clientId}
    and t.review_state not in ('rejected', 'duplicate') and t.txn_status <> 'failed' and t.txn_at < (${day}::date::timestamp at time zone 'Asia/Kolkata')`);
  return Number((((res as unknown as { rows?: unknown[] }).rows ?? (res as unknown as unknown[])) as { n: number }[])[0]?.n ?? 0);
}
