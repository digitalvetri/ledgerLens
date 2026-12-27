/**
 * Bank lines the client's own papers explain (a statement alone never makes a voucher; see explainedIn):
 *   - money of exactly what a party owes, or is owed, on its invoices so far: several bills paid together, or the rest
 *     of a bill paid in part. The line names the party in full, and nothing about that party is in doubt;
 *   - rent paid less TDS, when an income tax challan of the client pays exactly the TDS on it.
 * What stays in doubt (a part payment, a party both bought from and sold to, a bill waiting in Review) waits for a person.
 */
import { and, auditLog, clientDocuments, eq, sql, transactions, type Tx } from '@ledgerlens/db';
import { lockClient } from '@ledgerlens/server';
import { narrationParts, purposeHead } from '@ledgerlens/core/bank-narration';
import { INVOICE_WINDOW_DAYS } from '@ledgerlens/core/recon';
import { explainedIn } from './bankLineExplained';
import { sameName } from './partyNameMatch';

const DAY = 86_400_000;
/** Bill numbers of one payment, kept in one field. */
export const BILLS_JOIN = '\u001f';
const istDay = (d: Date) => new Date(d.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10);
const squash = (s: string | null | undefined) => String(s ?? '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]/g, '');

/** The party a bank line names: one whole part of the line is the name (or as much of a long name as the bank prints). */
export function partyOnLine(narration: string | null | undefined, names: readonly string[]): string | null {
  const parts = String(narration ?? '').split(/[-/|:]+/).map(squash).filter((p) => p.length >= 6);
  const hit = new Map(names.filter((n) => { const k = squash(n); return k.length >= 6 && parts.some((p) => p === k || (p.length >= 20 && k.startsWith(p))); }).map((n) => [squash(n), n]));
  return hit.size === 1 ? [...hit.values()][0]! : null;
}

/** Is `net` paid less TDS of `tds`, at 10% or 2% of the whole? (to the rupee for each rupee of TDS, as challans are rounded) */
export const isNetOf = (net: number, tds: number) => tds > 0 && [9, 49].some((x) => Math.abs(net - tds * x) <= 100 * x);

const explain = (tx: Tx, firmId: string, id: string, meta: Record<string, unknown>) =>
  tx.insert(auditLog).values({ firmId, actorUserId: null, action: 'transaction.explained', entity: 'transaction', entityId: id, meta });

export async function settleKnownLines(tx: Tx, firmId: string, clientId: string): Promise<{ outstanding: number; rent: number }> {
  const out = { outstanding: 0, rent: 0 };
  await lockClient(tx, clientId);
  const rows = await tx.select({
    id: transactions.id, source: transactions.source, at: transactions.txnAt, paise: transactions.amountPaise, dir: transactions.direction, kind: transactions.billKind, billNo: transactions.billNo,
    party: sql<string | null>`coalesce(${transactions.partyName}, case when ${transactions.direction} = 'inflow' then ${transactions.payerName} else ${transactions.payeeName} end)`,
    narration: transactions.narration, state: transactions.reviewState, recon: transactions.reconState, explained: explainedIn('transactions'),
    lineState: sql<string | null>`(select b.match_state::text from bank_lines b where b.id = "transactions"."bank_line_id")`,
  }).from(transactions).where(and(eq(transactions.firmId, firmId), eq(transactions.clientId, clientId), sql`${transactions.reviewState} not in ('rejected', 'duplicate')`, sql`${transactions.txnStatus} <> 'failed'`));
  const waiting = rows.filter((r) => r.source === 'statement' && !r.explained && r.lineState === 'unmatched' && r.at && r.paise).sort((a, b) => a.at!.getTime() - b.at!.getTime());
  if (!waiting.length) return out;

  const isBill = (k: string | null) => k === 'sale' || k === 'purchase' || k === 'sale_return' || k === 'purchase_return';
  const names = [...new Set(rows.filter((r) => isBill(r.kind) && r.party).map((r) => r.party!.trim()))];
  for (const w of waiting) {
    const party = partyOnLine(w.narration, names);
    if (!party) continue;
    const day = istDay(w.at!), side = w.dir === 'inflow' ? 'sale' : 'purchase';
    const same = (n: string | null) => !!n && squash(n) === squash(party);
    // Another name that may be the same party, or a paper of this party a person still has to check: not decided here.
    if (rows.some((r) => r.party && !same(r.party) && (isBill(r.kind) || r.source !== 'statement') && sameName(r.party, party) === 'maybe')) continue;
    const theirs = rows.filter((r) => same(r.party) && r.id !== w.id);
    if (theirs.some((r) => r.state === 'needs_review' || !r.paise || !r.at || (r.kind && !isBill(r.kind)))) continue;
    if (theirs.some((r) => (r.kind ?? '').startsWith(side === 'sale' ? 'purchase' : 'sale'))) continue; // bought from and sold to
    // Earlier money of this party that is itself unexplained: what is owed is not known.
    if (waiting.some((r) => r !== w && !r.party && r.at! <= w.at! && partyOnLine(r.narration, names) === party)) continue;
    if (await elsewhereInBooks(tx, firmId, clientId, party)) continue;
    const bills = theirs.filter((r) => r.kind === side && istDay(r.at!) <= day);
    if (!bills.length || Math.min(...bills.map((b) => b.at!.getTime())) < w.at!.getTime() - 2 * INVOICE_WINDOW_DAYS * DAY) continue;
    const others = theirs.filter((r) => r.kind !== side && (r.source !== 'statement' || r.explained) && istDay(r.at!) <= day);
    // A bill adds to what is owed; a return, or money the same way as this line, takes from it.
    const owed = bills.reduce((n, b) => n + b.paise!, 0) - others.reduce((n, r) => n + (r.kind || r.dir === w.dir ? 1 : -1) * r.paise!, 0);
    if (owed !== w.paise) continue;
    const open = bills.filter((b) => b.recon !== 'matched' && b.recon !== 'manually_matched');
    const refs = open.every((b) => b.billNo) && open.reduce((n, b) => n + b.paise!, 0) === owed ? open.map((b) => b.billNo!) : [];
    await tx.update(transactions).set({ partyName: party, updatedAt: new Date() }).where(eq(transactions.id, w.id));
    await explain(tx, firmId, w.id, { why: 'the money is exactly what the party owed on its invoices that day', party, bills: refs });
    w.party = party; w.explained = true;
    out.outstanding++;
  }

  // Rent less TDS: the challan's rent TDS is for the month before it was paid.
  const challans = await tx.select({ id: clientDocuments.id, result: clientDocuments.result }).from(clientDocuments)
    .where(and(eq(clientDocuments.firmId, firmId), eq(clientDocuments.clientId, clientId), eq(clientDocuments.docType, 'tax_challan'), sql`${clientDocuments.result} ? 'rentTds'`));
  for (const month of new Set(challans.map((c) => c.result!.rentTds!.month))) {
    const ofMonth = challans.filter((c) => c.result!.rentTds!.month === month);
    if (ofMonth.length !== 1) continue; // two challans for one month: a person says which rent each is of
    const lines = waiting.filter((w) => !w.explained && w.dir === 'outflow' && istDay(w.at!).startsWith(month) && purposeHead(narrationParts(w.narration).purpose)?.name === 'Rent');
    if (!lines.length || !isNetOf(lines.reduce((n, l) => n + l.paise!, 0), ofMonth[0]!.result!.rentTds!.paise)) continue;
    const godown = lines.every((l) => /\bgodown\b/i.test(l.narration ?? ''));
    for (const l of lines) {
      await explain(tx, firmId, l.id, { why: 'the bank line says rent, and the TDS challan pays exactly the TDS on it', documentId: ofMonth[0]!.id, ledger: { name: await rentLedger(tx, firmId, clientId, godown), under: 'Indirect Expenses' } });
      l.explained = true;
      out.rent++;
    }
  }
  return out;
}

/** The client's own rent account when it has just one; else a new one named for what the rent is of. */
async function rentLedger(tx: Tx, firmId: string, clientId: string, godown: boolean): Promise<string> {
  const have = (await tx.execute(sql`select l.name from de_ledgers l join de_companies c on c.id = l.company_id join de_groups g on g.id = l.group_id
    where c.firm_id = ${firmId} and c.client_id = ${clientId} and c.deleted_at is null and l.deleted_at is null and g.name ilike '%expense%' and l.name ~* '\\mrent\\M'`)) as unknown as { name: string }[];
  return have.length === 1 ? have[0]!.name : godown ? 'Godown Rent' : 'Rent';
}

/** Books holds something of this party that is not in the Ledger: an opening balance, or a voucher a person made. */
async function elsewhereInBooks(tx: Tx, firmId: string, clientId: string, party: string): Promise<boolean> {
  const r = (await tx.execute(sql`select 1 from de_ledgers l join de_companies c on c.id = l.company_id
    where c.firm_id = ${firmId} and c.client_id = ${clientId} and c.deleted_at is null and l.deleted_at is null and lower(l.name) = ${party.toLowerCase()}
      and (l.opening_balance_paise <> 0 or exists (select 1 from de_voucher_entries e join de_vouchers v on v.id = e.voucher_id
        where e.ledger_id = l.id and v.status = 'active' and v.deleted_at is null and not exists (select 1 from de_capture_postings p where p.voucher_id = v.id))) limit 1`)) as unknown as unknown[];
  return r.length > 0;
}
