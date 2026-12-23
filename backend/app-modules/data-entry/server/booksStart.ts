/**
 * Old years arriving in any order. Books begin with the first entries that reach them; when the papers of an earlier
 * year come later, the start is moved back here — only when that cannot harm what Books already say:
 *
 * - a few stray old bills never move it (a year counts once it has entries in MIN_MONTHS different months);
 * - never with a closed year, and never over an opening balance a person typed;
 * - openings set from a later trial balance are replaced only by an earlier one, and only when every month between
 *   the two has entries: the later trial balance then becomes that year end's check.
 *
 * Anything else waits, and booksWarnings says what is missing. Every move is in the audit log.
 * Functions ending in `Ctx` run inside Books' own transaction (inBooks, or a request).
 */
import { and, clientDocuments, eq, sql, transactions, type DocumentResult } from '@ledgerlens/db';
import { enqueue, logger, scheduleBooksSync } from '@ledgerlens/server';
import { AUTO_BOOKS_ACTOR, bankLedgerFor, bankOpenings, fyFor, inBooks } from './autoBooks';
import { ledgerBalances } from './engine/balances';
import { explainedIn } from './bankLineExplained';
import { writeAudit } from './lib/audit';
import { toNum } from './lib/money';
import { alive, currentCtx, prisma, rawTx } from './lib/prisma';

export const MIN_MONTHS = 3;
export interface StartCompany { id: string; booksBeginFrom: string; fyBeginMonth: number }
type Balances = NonNullable<DocumentResult['balances']>;

const dayAfter = (iso: string) => new Date(Date.parse(`${iso}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
const inr = (p: number) => `₹${(Math.abs(p) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthName = (ym: string) => `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
const today = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);

/** The months from `from` up to (not including) the month of `to`. Dates YYYY-MM-DD. */
export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  let [y, m] = from.split('-').map(Number) as [number, number];
  for (let ym = from.slice(0, 7); ym < to.slice(0, 7); ym = `${y}-${String(m).padStart(2, '0')}`) {
    out.push(ym);
    if (++m > 12) { m = 1; y++; }
  }
  return out;
}

/** The start of the earliest financial year that really has entries (MIN_MONTHS months of it), before `begin`; else null. */
export function earlierStart(months: Iterable<string>, begin: string, fyBeginMonth = 4): string | null {
  const years = new Map<string, number>();
  for (const ym of new Set(months)) {
    const start = fyFor(`${ym}-01`, fyBeginMonth).startDate;
    years.set(start, (years.get(start) ?? 0) + 1);
  }
  return [...years].filter(([start, n]) => start < begin && n >= MIN_MONTHS).map(([start]) => start).sort()[0] ?? null;
}

/** Months (IST) of the client's Ledger entries dated before `before`, with how many entries each has. */
async function entryMonthsCtx(clientId: string, before: string): Promise<Map<string, number>> {
  const day = sql<string>`to_char(${transactions.txnAt} at time zone 'Asia/Kolkata', 'YYYY-MM-DD')`;
  const rows = await rawTx().select({ day, n: sql<number>`count(*)::int` }).from(transactions)
    .where(and(eq(transactions.firmId, currentCtx().firmId), eq(transactions.clientId, clientId), sql`${transactions.reviewState} in ('approved', 'auto_approved')`,
      sql`${transactions.txnStatus} <> 'failed'`, sql`${transactions.amountPaise} > 0`, sql`${transactions.txnAt} is not null`, sql`${day} < ${before}`))
    .groupBy(day);
  const out = new Map<string, number>();
  for (const r of rows) out.set(r.day.slice(0, 7), (out.get(r.day.slice(0, 7)) ?? 0) + Number(r.n));
  return out;
}

async function balanceDocsCtx(clientId: string) {
  const rows = await rawTx().select({ id: clientDocuments.id, fileName: clientDocuments.fileName, result: clientDocuments.result }).from(clientDocuments)
    .where(and(eq(clientDocuments.firmId, currentCtx().firmId), eq(clientDocuments.clientId, clientId), sql`(${clientDocuments.result} ? 'balances' or ${clientDocuments.result} ? 'opening')`));
  return rows.map((r) => ({ id: r.id, fileName: r.fileName, opening: r.result?.opening ?? null, balances: (r.result?.balances ?? null) as Balances | null }));
}

/** What stands in the way of moving the start, and which openings came from a document (they may be replaced). */
async function openingsCtx(clientId: string, companyId: string) {
  const { firmId } = currentCtx();
  const closed = await prisma.bookkeepingFinancialYear.count({ where: { tallyCompanyId: companyId, closed: true } });
  const ledgers = await prisma.bookkeepingLedger.findMany({ where: { tallyCompanyId: companyId, ...alive }, select: { id: true, name: true, openingBalancePaise: true, openingBalanceType: true, group: { select: { name: true } } } });
  const books = new Map<string, { name: string; under: string }>(ledgers.map((l) => [l.name.toLowerCase(), { name: l.name, under: l.group?.name ?? '' }]));
  const set = (await balanceDocsCtx(clientId)).filter((d) => d.opening);
  const fromDoc = new Map(set.flatMap((d) => (d.opening!.rows ?? []).map((r) => [r.ledger.toLowerCase(), r.type === 'cr' ? -r.paise : r.paise] as const)));
  const banks = new Map((await bankOpenings(rawTx(), firmId, clientId)).map((b) => [bankLedgerFor(b.name, books, b.last4).toLowerCase(), b]));
  const typed: string[] = [], replace: string[] = [];
  for (const l of ledgers) {
    const now = toNum(l.openingBalancePaise) * (l.openingBalanceType === 'cr' ? -1 : 1);
    if (!now) continue;
    const bank = banks.get(l.name.toLowerCase());
    if (fromDoc.get(l.name.toLowerCase()) === now) replace.push(l.id);
    else if (bank && (bank.opening === now || bank.autoValues.has(now))) continue; // its statements set it, and set it again
    else typed.push(l.name);
  }
  return { closed: closed > 0, typed, replace, docIds: set.map((d) => d.id) };
}

export interface Rebase { to: string; ledgerIds: string[]; docIds: string[] }

/** May a trial balance as on the day before `to` become the openings, though Books begin later? The plan, or why not. */
export async function planRebaseCtx(clientId: string, co: StartCompany, to: string): Promise<Rebase | { blocked: string }> {
  const o = await openingsCtx(clientId, co.id);
  if (o.closed) return { blocked: 'a financial year is closed' };
  if (o.typed.length) return { blocked: `opening balances were typed by a person (${o.typed.slice(0, 3).join(', ')})` };
  const have = await entryMonthsCtx(clientId, co.booksBeginFrom);
  const missing = monthsBetween(to, co.booksBeginFrom).filter((m) => !have.has(m));
  if (missing.length) return { blocked: `there are no entries yet for ${missing.slice(0, 6).map(monthName).join(', ')}${missing.length > 6 ? ` and ${missing.length - 6} more month(s)` : ''}` };
  return { to, ledgerIds: o.replace, docIds: o.docIds };
}

/** Moves the start (and clears the later openings it replaces). Runs in the caller's transaction, so it undoes with it. */
export async function applyRebaseCtx(co: StartCompany, r: Rebase, why: string, actorUserId: string = AUTO_BOOKS_ACTOR): Promise<void> {
  if (r.ledgerIds.length) {
    await prisma.bookkeepingLedger.updateMany({ where: { tallyCompanyId: co.id, id: { in: r.ledgerIds } }, data: { openingBalancePaise: 0 } });
    await prisma.bookkeepingOpeningBill.deleteMany({ where: { tallyCompanyId: co.id, ledgerId: { in: r.ledgerIds } } });
  }
  await prisma.bookkeepingCompany.update({ where: { id: co.id }, data: { booksBeginFrom: r.to } });
  const person = actorUserId !== AUTO_BOOKS_ACTOR;
  await writeAudit({ actorUserId: person ? actorUserId : null, action: 'company.books_begin_moved', entityType: 'company', entityId: co.id, before: { booksBeginFrom: co.booksBeginFrom }, after: { booksBeginFrom: r.to, by: actorUserId, reason: why, openingsReplaced: r.ledgerIds.length } });
}

/** Balance papers are worked again (from their saved reads): after a move, each may now be the openings or a year-end check. */
export async function reworkBalancePapers(firmId: string, clientId: string, ids: string[]): Promise<void> {
  if (!ids.length) return;
  await inBooks(firmId, async () => {
    for (const id of ids) await rawTx().update(clientDocuments).set({ result: null }).where(and(eq(clientDocuments.firmId, firmId), eq(clientDocuments.clientId, clientId), eq(clientDocuments.id, id)));
  });
  for (const id of ids) await enqueue('document-sort', { firmId, documentId: id, enter: true }, { jobId: `doc-${id}-start-${Date.now()}` });
}

/** After openings were set over later ones: the papers those came from are worked again, and waiting entries post. */
export async function afterRebase(firmId: string, clientId: string, r: Rebase): Promise<void> {
  await reworkBalancePapers(firmId, clientId, r.docIds);
  await scheduleBooksSync(firmId, clientId, 'books start moved back');
}

/**
 * Entries of an earlier year are in the Ledger: the start moves back to that year when nothing stands in the way. When
 * later openings are set, an earlier trial balance must take their place: if one is here and the months are complete, it
 * is worked again (and moves the start itself). Returns the new start when it was moved.
 */
export async function startForOlder(firmId: string, clientId: string, co: StartCompany): Promise<string | null> {
  const plan = await inBooks(firmId, async () => {
    const months = await entryMonthsCtx(clientId, co.booksBeginFrom);
    if (!months.size) return null;
    const o = await openingsCtx(clientId, co.id);
    if (o.closed || o.typed.length) return null;
    const papers = (await balanceDocsCtx(clientId)).filter((d) => !d.opening && d.balances && dayAfter(d.balances.asOf) < co.booksBeginFrom)
      .sort((a, b) => a.balances!.asOf.localeCompare(b.balances!.asOf));
    if (o.replace.length) {
      const ready = papers.find((d) => monthsBetween(dayAfter(d.balances!.asOf), co.booksBeginFrom).every((m) => months.has(m)));
      return ready ? { rework: [ready.id] } : null;
    }
    const to = earlierStart(months.keys(), co.booksBeginFrom, co.fyBeginMonth);
    if (!to) return null;
    await applyRebaseCtx(co, { to, ledgerIds: [], docIds: [] }, 'entries of an earlier year arrived');
    return { to, rework: papers.map((d) => d.id) };
  });
  if (!plan) return null;
  await reworkBalancePapers(firmId, clientId, plan.rework);
  if (!('to' in plan) || !plan.to) return null;
  logger.info({ firmId, clientId, companyId: co.id, from: co.booksBeginFrom, to: plan.to }, 'books-sync: Books start moved back for earlier entries');
  return plan.to;
}

/** Is this a year end Books really cover (entries in MIN_MONTHS months before it)? Then a trial balance of it is a check. */
export async function isCoveredYearEnd(firmId: string, clientId: string, co: StartCompany, asOf: string): Promise<boolean> {
  if (Number(dayAfter(asOf).slice(5, 7)) !== co.fyBeginMonth || dayAfter(asOf).slice(8) !== '01') return false;
  const months = await inBooks(firmId, () => entryMonthsCtx(clientId, dayAfter(asOf)));
  return [...months.keys()].filter((m) => m >= co.booksBeginFrom.slice(0, 7)).length >= MIN_MONTHS;
}

/* ---------- what is said to the accountant (booksWarnings) ---------- */

/**
 * Each client trial balance / balance sheet of a later year end against Books on that day, ledger by ledger. Capital,
 * income and expenses are left out: they hold the year's profit, which each side carries at its own time.
 */
export async function yearEndChecksCtx(companyId: string, clientId: string): Promise<{ asOf: string; fileName: string; matched: number; differ: string[]; missing: string[] }[]> {
  const co = await prisma.bookkeepingCompany.findFirst({ where: { id: companyId }, select: { booksBeginFrom: true } });
  const docs = (await balanceDocsCtx(clientId)).filter((d) => !d.opening && d.balances && co && d.balances.asOf >= co.booksBeginFrom);
  const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const out: { asOf: string; fileName: string; matched: number; differ: string[]; missing: string[] }[] = [];
  for (const d of docs) {
    const rows = await ledgerBalances(companyId, { to: d.balances!.asOf });
    const books = new Map(rows.map((r) => [key(r.ledgerName), r]));
    const last4 = (s: string) => s.match(/(\d{4})\D*$/)?.[1];
    let matched = 0;
    const differ: string[] = [], missing: string[] = [];
    const side = (p: number) => `${inr(p)} ${p < 0 ? 'Cr' : 'Dr'}`;
    for (const r of d.balances!.rows) {
      const want = r.type === 'cr' ? -r.paise : r.paise;
      const bank = r.group === 'Bank Accounts' && last4(r.ledger) ? rows.filter((b) => b.primaryGroupName === 'Bank Accounts' && last4(b.ledgerName) === last4(r.ledger)) : [];
      const have = books.get(key(r.ledger)) ?? (bank.length === 1 ? bank[0] : undefined);
      const group = `${have?.primaryGroupName ?? ''} ${r.group ?? ''}`;
      if (/capital|reserves|sales|purchase|income|expense|revenue/i.test(group) || /profit|capital|drawings/i.test(r.ledger)) continue;
      if (!have) missing.push(`${r.ledger} ${side(want)}`);
      else if (Math.abs(have.closingPaise - want) > 100) differ.push(`${r.ledger}: client ${side(want)}, Books ${side(have.closingPaise)}`);
      else matched++;
    }
    out.push({ asOf: d.balances!.asOf, fileName: d.fileName, matched, differ, missing });
  }
  return out.sort((a, b) => a.asOf.localeCompare(b.asOf));
}

/** Entries dated before Books begin: how many wait, and what would let them in. */
export async function olderWaitingCtx(companyId: string, clientId: string): Promise<{ count: number; why: string }> {
  const co = (await prisma.bookkeepingCompany.findFirst({ where: { id: companyId }, select: { id: true, booksBeginFrom: true, fyBeginMonth: true } })) as StartCompany | null;
  const months = co ? await entryMonthsCtx(clientId, co.booksBeginFrom) : new Map<string, number>();
  const count = [...months.values()].reduce((n, x) => n + x, 0);
  if (!co || !count) return { count: 0, why: '' };
  const o = await openingsCtx(clientId, companyId);
  const to = earlierStart(months.keys(), co.booksBeginFrom, co.fyBeginMonth);
  const first = [...months.keys()].sort()[0]!;
  const from = to ?? fyFor(`${first}-01`, co.fyBeginMonth).startDate;
  const gaps = monthsBetween(from, co.booksBeginFrom).filter((m) => !months.has(m));
  const why = o.closed ? 'A financial year is closed: reopen it, then change the Books start date in Companies.'
    : o.typed.length ? `Opening balances were typed by a person (${o.typed.slice(0, 3).join(', ')}), so the start is not moved on its own: change it in Companies if these years belong in Books.`
      : o.replace.length ? `The openings came from a later trial balance. Send the trial balance as on the day before ${from}${gaps.length ? ` and the papers for ${gaps.slice(0, 6).map(monthName).join(', ')}${gaps.length > 6 ? ` and ${gaps.length - 6} more month(s)` : ''}` : ''}: Books then start from ${from} on their own.`
        : to ? 'Books will start from that year at the next sync.'
          : `Only ${months.size} month(s) of that year have entries, so the start is not moved on its own: send the rest of the year, or change the start date in Companies.`;
  return { count, why };
}

/** Year by year: what reached the Ledger, what is in Books, what is not, and the months with nothing at all. */
export async function yearsCtx(companyId: string, clientId: string): Promise<{ label: string; entries: number; inBooks: number; review: number; notPosted: number; emptyMonths: string[] }[]> {
  const co = await prisma.bookkeepingCompany.findFirst({ where: { id: companyId }, select: { fyBeginMonth: true } });
  const res = await rawTx().execute(sql`
    select to_char(t.txn_at at time zone 'Asia/Kolkata', 'YYYY-MM') as ym, count(*)::int as n,
      count(*) filter (where t.review_state = 'needs_review')::int as review,
      count(*) filter (where t.review_state <> 'needs_review' and p.status = 'posted')::int as posted
    from transactions t left join de_capture_postings p on p.transaction_id = t.id and p.company_id = ${companyId}
    where t.firm_id = ${currentCtx().firmId} and t.client_id = ${clientId} and t.txn_at is not null and t.txn_status <> 'failed' and t.review_state not in ('rejected', 'duplicate') and ${explainedIn('t')}
    group by 1 order by 1`);
  const rows = ((res as unknown as { rows?: unknown[] }).rows ?? (res as unknown as unknown[])) as { ym: string; n: number; review: number; posted: number }[];
  const years = new Map<string, { start: string; end: string; label: string; months: Set<string>; n: number; review: number; posted: number }>();
  for (const r of rows) {
    const fy = fyFor(`${r.ym}-01`, co?.fyBeginMonth ?? 4);
    const y = years.get(fy.startDate) ?? { start: fy.startDate, end: fy.endDate, label: fy.label, months: new Set<string>(), n: 0, review: 0, posted: 0 };
    y.months.add(r.ym); y.n += Number(r.n); y.review += Number(r.review); y.posted += Number(r.posted);
    years.set(fy.startDate, y);
  }
  const now = today();
  return [...years.values()].sort((a, b) => a.start.localeCompare(b.start)).map((y) => ({
    label: y.label, entries: y.n, inBooks: y.posted, review: y.review, notPosted: y.n - y.posted - y.review,
    emptyMonths: monthsBetween(y.start, dayAfter(y.end) < now ? dayAfter(y.end) : now).filter((m) => !y.months.has(m)).map(monthName),
  }));
}

/** A person changes the start (Companies). Entries already in Books must stay inside it. */
export async function checkStartChangeCtx(companyId: string, to: string, sure: boolean): Promise<string | null> {
  if (await prisma.bookkeepingFinancialYear.count({ where: { tallyCompanyId: companyId, closed: true } })) return 'A financial year is closed. Reopen it before changing the start date.';
  const before = await prisma.bookkeepingVoucher.count({ where: { tallyCompanyId: companyId, ...alive, status: 'active', date: { lt: to } } });
  if (before) return `${before} voucher(s) are dated before ${to}, so Books cannot start then.`;
  if (sure) return null;
  const openings = await prisma.bookkeepingLedger.count({ where: { tallyCompanyId: companyId, ...alive, NOT: { openingBalancePaise: 0 } } });
  return openings ? `CONFIRM: ${openings} ledger(s) have opening balances. They will count as on the day before ${to}. Check them after the change.` : null;
}
