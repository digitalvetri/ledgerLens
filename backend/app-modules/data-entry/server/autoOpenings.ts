/**
 * Client Documents → Books opening balances: a previous-year trial balance / balance sheet / opening-balance sheet,
 * or a debtors / creditors list, sets each ledger's opening balance in the client's AuditOS Books company through the
 * existing import (BookkeepingDataService 'opening_balances').
 *
 * Never forced: an unbalanced trial balance, a ledger whose group cannot be told, a date that does not match the
 * books, or a ledger that already has a different opening typed by a person — the whole file is held with the exact
 * reason and nothing changes. The one figure that does give way is a bank opening Books itself took from a bank
 * statement (openingEvidence.ts). Three dates are kept apart: the financial year (never touched here), the day the books
 * begin (may move to the day after the sheet, only together with its balances), and the day a balance belongs to.
 * Income / expense balances of the old year are not carried forward: their net goes to
 * "Profit & Loss A/c" (under Capital Account), as a closed year's profit does. Safe to run again.
 */
import { balanceSheetRows } from '@ledgerlens/core/balance-sheet';
import { CONTROL_ROW, groupFromHeading, groupFromName, parentGroupOf, readOpeningBalances, type OpeningRead } from '@ledgerlens/core/trial-balance';
import { clientDocuments, eq } from '@ledgerlens/db';
import { prisma, alive, rawTx } from './lib/prisma';
import { toNum } from './lib/money';
import { writeAudit } from './lib/audit';
import { AUTO_BOOKS_ACTOR, createCompany, findCompany, fyFor, inBooks, session } from './autoBooks';
import { MANUAL_NOTE, isManual } from '../../ledger/server/manual';
import { afterRebase, applyRebaseCtx, isCoveredYearEnd, planRebaseCtx, type Rebase } from './booksStart';
import { OPENINGS_SET, bankWords, entriesBeforeCtx, inferredBankOpeningsCtx, paperOpeningsCtx, signedOf, type BooksLedger } from './openingEvidence';
import { sameName } from './partyNameMatch';
import { BookkeepingDataService } from './services/BookkeepingDataService';

export interface OpeningOutcome {
  state: 'set' | 'held' | 'reconciled' | 'reference'; ledgers: number; totalPaise: number; note: string; created?: number; profitPaise?: number;
  /** a current outstanding list (dated on / after the books begin), compared with Books — never set as openings */
  recon?: { rows: number; matched: number; missing: string[]; mismatched: string[] };
  /** what was set, and the balances as read (kept with the document: a later year may need them) */
  rows?: { ledger: string; paise: number; type: 'dr' | 'cr' }[];
  balances?: { asOf: string; rows: { ledger: string; group: string | null; paise: number; type: 'dr' | 'cr' }[] };
}

/** Ends the transaction without keeping anything, and hands back why. */
class NotSet extends Error { constructor(readonly outcome: OpeningOutcome) { super(outcome.note); } }

const previousDay = (iso: string) => new Date(Date.parse(`${iso}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
const dayAfter = (iso: string) => new Date(Date.parse(`${iso}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dmy = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTH[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;
const PARTY = new Set(['Sundry Debtors', 'Sundry Creditors']);
/** "Sundry Debtors 1,20,000" as one line: a group's total standing in for its parties. */
const lumpOf = (name: string) => { const g = groupFromHeading(name); return g && PARTY.has(g) ? g : null; };
const rs = (p: number) => `₹${(p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`;
export const PL_LEDGER = 'Profit & Loss A/c';
export const UNDATED_WAIT = 'This list has no date: it is used once the dated opening balances (trial balance / opening sheet) are set, as on the same day';

/** kind: 'trial_balance' needs Dr = Cr; a debtors / creditors list is one side only (it is not a full trial balance). */
export async function fileOpeningBalances(
  firmId: string,
  clientId: string,
  clientName: string,
  sheets: { rows: string[][] }[],
  kind: 'trial_balance' | 'debtors' | 'creditors',
  /** the as-on date from the file's name / sorting, used only when the sheet itself prints none */
  asOfHint?: string | null,
  /** the file says it is the opening list ("creditors opening", "opening balances") */
  opening = false,
  /** the client document the list was read from (kept on each bill-wise opening) */
  documentId?: string | null,
): Promise<OpeningOutcome> {
  let balances: OpeningOutcome['balances'];
  const held = (note: string): OpeningOutcome => ({ state: 'held', ledgers: 0, totalPaise: 0, note, ...(balances ? { balances } : {}) });
  if (await isManual(firmId, clientId)) return held(MANUAL_NOTE);
  const defaultGroup = kind === 'debtors' ? 'Sundry Debtors' : kind === 'creditors' ? 'Sundry Creditors' : null;
  const reads = sheets.map((s): OpeningRead & { balanceSheet?: boolean } => {
    const b = kind === 'trial_balance' ? balanceSheetRows(s.rows) : null;
    const r = readOpeningBalances(b?.rows ?? s.rows, { defaultGroup });
    return b ? { ...r, issues: [...b.issues, ...r.issues], balanceSheet: true } : r;
  });
  const read = reads.find((r) => r.rows.length);
  if (read && !read.asOf && asOfHint) read.asOf = asOfHint;
  // A debtors / creditors list with no date at all is never taken as openings unless it says it is the opening list:
  // it could just as well be a current list.
  if (read && !read.asOf && kind !== 'trial_balance' && !opening) {
    return held('The date this list is "as on" is not on the file or in its name: tell us the date (e.g. 30-09-2026). Nothing was set');
  }
  if (!read) return held('No ledger balances found: the sheet needs a Particulars / Ledger column and Debit + Credit (or Amount) columns');
  if (kind === 'trial_balance' && read.totals.dr !== read.totals.cr) {
    const gap = read.totals.dr - read.totals.cr, size = Math.abs(gap), more = gap > 0 ? 'dr' : 'cr';
    // Where the difference may come from, as a lead for a person. Never put right here.
    const same = read.rows.filter((r) => r.paise === size).map((r) => r.ledger), half = read.rows.filter((r) => r.paise * 2 === size && r.type === more).map((r) => r.ledger);
    const lead = [
      read.issues.slice(0, 3).join('; '),
      half.length ? `${half.slice(0, 3).join(' / ')} is exactly half of the difference: it may be on the wrong side` : '',
      same.length ? `${same.slice(0, 3).join(' / ')} is exactly the difference: its other side may be missing` : '',
    ].filter(Boolean).join('; ');
    return held(`The ${read.balanceSheet ? 'balance sheet' : 'trial balance'} does not agree: debit ${rs(read.totals.dr)} vs credit ${rs(read.totals.cr)} (difference ${rs(size)}). ${lead ? `Check: ${lead}. ` : ''}Nothing was set and no balancing entry was made — send the corrected ${read.balanceSheet ? 'balance sheet' : 'trial balance'}`);
  }
  if (kind === 'trial_balance' && read.issues.length) return held(`Some figures need a check: ${read.issues.slice(0, 5).join('; ')}. Nothing was set`);
  if (kind === 'trial_balance') {
    const odd = read.rows.filter((r) => r.type === 'cr' && (r.group === 'Stock-in-Hand' || r.group === 'Cash-in-Hand'));
    if (odd.length) return held(`${odd.map((r) => `${r.ledger} ${rs(r.paise)}`).join(', ')} is on the credit side: stock and cash in hand cannot be owed. Tell us which side is right. Nothing was set`);
  }

  if (kind === 'trial_balance' && read.asOf) balances = { asOf: read.asOf, rows: read.rows.map((r) => ({ ledger: r.ledger, group: r.group, paise: r.paise, type: r.type })) };

  let co = await findCompany(firmId, clientId);
  if (!co) {
    if (!read.asOf) return held('The date these balances are "as on" is not on the file: tell us the date (e.g. 31-03-2026)');
    await createCompany(firmId, clientId, clientName, dayAfter(read.asOf), true);
    co = await findCompany(firmId, clientId);
    if (!co) throw new Error('Books company was not created');
  }
  const company = co;
  if (!read.asOf && kind === 'trial_balance') return held('The date these balances are "as on" is not on the file: tell us the date (e.g. 31-03-2026). Nothing was set');
  // An undated opening list (a creditors / debtors "opening" sheet) belongs to the dated openings: it waits until
  // those are set (a trial balance / opening balance sheet with its date), then is used as on the same day.
  if (!read.asOf && kind !== 'trial_balance') {
    const any = await inBooks(firmId, () => prisma.bookkeepingLedger.count({ where: { tallyCompanyId: company.id, ...alive, NOT: { openingBalancePaise: 0 } } }));
    if (!any) return held(UNDATED_WAIT);
  }
  // A debtors / creditors list dated on or after the day the books begin is a CURRENT list, not openings: it is
  // compared with the parties' balances in Books (what is missing or different is said), and nothing is set.
  if (kind !== 'trial_balance' && read.asOf && dayAfter(read.asOf) > company.booksBeginFrom) {
    const asOf = read.asOf;
    return inBooks(firmId, async () => {
      const { BookkeepingReportService } = await import('./services/BookkeepingReportService');
      const out = await BookkeepingReportService.outstandings(session(firmId), company.id, { side: kind === 'debtors' ? 'receivable' : 'payable', asOf });
      const books = new Map(out.parties.map((p) => [p.ledger_name.toLowerCase().replace(/[^a-z0-9]/g, ''), p.total_paise]));
      const missing: string[] = [], mismatched: string[] = [];
      let matched = 0;
      for (const r of read.rows) {
        const have = books.get(r.ledger.toLowerCase().replace(/[^a-z0-9]/g, ''));
        if (have == null) missing.push(`${r.ledger} ${rs(r.paise)}`);
        else if (Math.abs(have - r.paise) > 100) mismatched.push(`${r.ledger}: list ${rs(r.paise)}, Books ${rs(have)}`);
        else matched++;
      }
      const note = `A current ${kind} list as on ${asOf} (the books begin ${company.booksBeginFrom}), so it is not used as opening balances. Compared with Books: ${matched} of ${read.rows.length} agree`
        + (mismatched.length ? `; ${mismatched.length} differ — ${mismatched.slice(0, 5).join('; ')}` : '')
        + (missing.length ? `; ${missing.length} not in Books — ${missing.slice(0, 5).join('; ')}` : '');
      return { state: 'reconciled' as const, ledgers: 0, totalPaise: read.totals.dr + read.totals.cr, note, recon: { rows: read.rows.length, matched, missing, mismatched } };
    });
  }
  // Balances as on a later day than the one before the books begin ("as on 31 Aug", carried forward from 1 Sep): the
  // books may begin the day after them, when that leaves nothing out and no person's opening is there. The move is made
  // with the balances, in one step (a sheet that is held moves nothing), said in the note and kept in the audit log.
  // The financial year itself never changes.
  let moved = '', move: string | null = null, stays = '';
  if (read.asOf && dayAfter(read.asOf) > company.booksBeginFrom && !(balances && (await isCoveredYearEnd(firmId, clientId, company, balances.asOf)))) {
    const begin = dayAfter(read.asOf);
    const found = await inBooks(firmId, async () => {
      const ledgers = await booksLedgersCtx(company.id), auto = await inferredBankOpeningsCtx(clientId, company.id, ledgers);
      return {
        vouchers: await prisma.bookkeepingVoucher.count({ where: { tallyCompanyId: company.id, ...alive, date: { lt: begin } } }),
        entries: await entriesBeforeCtx(clientId, begin),
        other: ledgers.filter((l) => l.signed && !auto.has(l.name.toLowerCase())).map((l) => l.name),
        closed: await prisma.bookkeepingFinancialYear.count({ where: { tallyCompanyId: company.id, closed: true } }),
      };
    });
    if (fyFor(begin, company.fyBeginMonth).startDate !== fyFor(company.booksBeginFrom, company.fyBeginMonth).startDate) stays = 'that is in another financial year';
    else if (found.closed) stays = 'a financial year is closed';
    else if (found.vouchers || found.entries) stays = `${Math.max(found.vouchers, found.entries)} entr${Math.max(found.vouchers, found.entries) === 1 ? 'y is' : 'ies are'} dated before ${dmy(begin)}`;
    else if (found.other.length) stays = `opening balances are already set (${found.other.slice(0, 3).join(', ')})`;
    else move = begin;
  }
  const begins = move ?? company.booksBeginFrom;
  // Books already run through this year end: the client's own closing balances check them (see booksWarnings).
  if (balances && dayAfter(balances.asOf) > begins && (await isCoveredYearEnd(firmId, clientId, company, balances.asOf))) {
    return { state: 'reconciled', ledgers: 0, totalPaise: read.totals.dr, balances, note: `Year-end balances as on ${balances.asOf}: the books begin ${company.booksBeginFrom}, so they are not openings. They are compared with Books, and any difference is listed in the Books checks` };
  }
  // An earlier year's closing balances, with every month since then entered: the books really begin there.
  let rebase: Rebase | null = null, why = '';
  if (balances && dayAfter(balances.asOf) < begins) {
    const plan = await inBooks(firmId, () => planRebaseCtx(clientId, company, dayAfter(balances!.asOf)));
    if ('blocked' in plan) why = plan.blocked;
    else rebase = plan;
  }
  // A previous year's statements (balances before the books' own openings, which are already set): a reference paper.
  // Nothing in Books changes; only a person may move the books' start date.
  if (!rebase && read.asOf && dayAfter(read.asOf) < begins) {
    const haveOpenings = await inBooks(firmId, () => prisma.bookkeepingLedger.count({ where: { tallyCompanyId: company.id, ...alive, NOT: { openingBalancePaise: 0 } } }));
    if (haveOpenings) return { state: 'reference', ledgers: 0, totalPaise: 0, note: `Balances as on ${read.asOf}, before the books' openings (as on ${previousDay(company.booksBeginFrom)}): kept as a previous-year reference — the Books openings are not changed${why ? ` (${why})` : ''}`, ...(balances ? { balances } : {}) };
  }
  if (!rebase && read.asOf && dayAfter(read.asOf) !== begins) {
    // Never moved silently: the books' start date stays as it is and a person decides.
    return held(dayAfter(read.asOf) > company.booksBeginFrom
      ? `These balances are as on ${read.asOf}, but the books begin on ${company.booksBeginFrom}: balances in the middle of the year cannot be openings. Either change the books' start date to ${dayAfter(read.asOf)} (Books → Companies) if the books really begin then, or send the balances as on ${previousDay(company.booksBeginFrom)}. Nothing was set${stays ? ` (the start is not moved on its own: ${stays})` : ''}`
      : `These balances are as on ${read.asOf}, before the books begin on ${company.booksBeginFrom}: send the balances as on ${previousDay(company.booksBeginFrom)}. Nothing was set${why ? ` (the start is not moved back: ${why})` : ''}`);
  }

  const done = await inBooks(firmId, async (): Promise<OpeningOutcome> => {
    if (rebase) {
      await applyRebaseCtx(company, rebase, `opening balances as on ${read.asOf}`)
      moved = `Books start date moved back from ${company.booksBeginFrom} to ${rebase.to}: the earlier year's entries and balances are here. `
      company.booksBeginFrom = rebase.to
    }
    const wasBegin = company.booksBeginFrom
    if (move) {
      await prisma.bookkeepingCompany.update({ where: { id: company.id }, data: { booksBeginFrom: move } })
      await writeAudit({ actorUserId: null, action: 'company.books_begin_moved', entityType: 'company', entityId: company.id, before: { booksBeginFrom: wasBegin }, after: { booksBeginFrom: move, by: AUTO_BOOKS_ACTOR, reason: `opening balances as on ${read.asOf}`, financialYear: 'not changed' } })
      moved = `Books start date moved from ${wasBegin} to ${move} to match these openings (no entry is dated before it; the financial year is not changed). `
      company.booksBeginFrom = move
    }
    // Not set after all: a move made for it must not stay.
    const held = (note: string): OpeningOutcome => { throw new NotSet({ state: 'held', ledgers: 0, totalPaise: 0, note, ...(balances ? { balances } : {}) }) }
    const groups = await prisma.bookkeepingGroup.findMany({ where: { tallyCompanyId: company.id, ...alive }, select: { id: true, name: true, affectsPL: true } })
    const groupBy = new Map(groups.map((g) => [g.name.toLowerCase(), g]))
    const ledgers = await prisma.bookkeepingLedger.findMany({
      where: { tallyCompanyId: company.id, ...alive },
      select: { id: true, name: true, groupId: true, openingBalancePaise: true, openingBalanceType: true },
    })
    const ledgerBy = new Map(ledgers.map((l) => [l.name.toLowerCase(), l]))
    const groupById = new Map(groups.map((g) => [g.id, g]))

    const booksLedgers = await booksLedgersCtx(company.id)
    const auto = await inferredBankOpeningsCtx(clientId, company.id, booksLedgers)
    const paper = await paperOpeningsCtx(clientId, company.id)
    const unknown: string[] = [], conflicts: string[] = [], replaced: { ledger: string; was: number; now: number; day: string | null }[] = [], taken = new Map<string, string>()
    /** What Books has may give way only when Books itself took it from a bank statement. */
    const settle = (name: string, now: number, row: string) => {
      const have = booksLedgers.find((l) => l.name.toLowerCase() === name.toLowerCase())
      if (!have?.signed || have.signed === now) return true
      const was = auto.get(name.toLowerCase())
      if (was && kind === 'trial_balance') { replaced.push({ ledger: name, was: was.signed, now, day: was.day }); return true }
      const by = paper.get(name.toLowerCase())
      const side = (p: number) => `${rs(Math.abs(p))} ${p < 0 ? 'cr' : 'dr'}`
      conflicts.push(`${row}: Books has ${side(have.signed)} (${by?.signed === have.signed ? `set from ${by.from}` : 'typed or confirmed by a person'}), the file says ${side(now)}`)
      return false
    }
    /** A customer / supplier written a little differently ("& Granites" / "and Granites", "Pvt Ltd") is the same ledger. */
    const sameParty = (name: string, group: string | null) => {
      if (!group || !PARTY.has(group)) return undefined
      const hits = ledgers.filter((l) => PARTY.has(groupById.get(l.groupId)?.name ?? '') && sameName(l.name, name) === 'same')
      return hits.length === 1 ? hits[0] : undefined
    }
    // "Sundry Debtors 1,20,000" on the sheet when the customers' own openings are here already: the same money.
    const partiesOf = (group: string) => booksLedgers.filter((l) => l.group === group && l.signed && !lumpOf(l.name))
    const covered = new Set<string>()
    for (const r of kind === 'trial_balance' ? read.rows.filter((x) => lumpOf(x.ledger) && !CONTROL_ROW.test(x.ledger)) : []) {
      const have = partiesOf(lumpOf(r.ledger)!), sum = have.reduce((n, l) => n + l.signed, 0)
      if (!have.length || read.rows.some((x) => have.some((h) => h.name.toLowerCase() === x.ledger.toLowerCase()))) continue
      if (sum !== signedOf(r)) return held(`${r.ledger} is ${rs(r.paise)} on the sheet, but the ${have.length} part${have.length === 1 ? 'y' : 'ies'} already set in Books add up to ${rs(Math.abs(sum))}. Tell us which is right. Nothing was set`)
      covered.add(r.ledger)
    }
    const plan: { ledger: string; groupId: string | null; paise: number; type: 'dr' | 'cr'; pl: boolean }[] = []
    // A group total kept as one line ("Sundry Debtors (see sheet)"): its parties come from the debtors / creditors
    // list, so it is not a ledger of its own — it is kept only to tell whether the list agrees with it.
    const isControl = (r: { ledger: string }) => CONTROL_ROW.test(r.ledger) || covered.has(r.ledger)
    const control = () => read.rows.filter(isControl)
    // A bank named differently in the file ("XYZ Bank A/c XXXXXXXX4521") is the client's bank ledger with the same
    // last 4 digits — never a second bank ledger.
    const banks = ledgers.filter((l) => groupById.get(l.groupId)?.name === 'Bank Accounts')
    const sameBank = (name: string) => {
      const d = name.match(/(\d{4})\D*$/)?.[1]
      // "HDFC Bank" with no number is Books' "HDFC Bank XX4417" when each side has only one account of that bank.
      const w = bankWords(name), alone = !d && !!w && read.rows.filter((x) => bankWords(x.ledger) === w).length <= 1
      const hits = d ? banks.filter((b) => b.name.match(/(\d{4})\D*$/)?.[1] === d) : alone ? banks.filter((b) => bankWords(b.name) === w) : []
      return hits.length === 1 ? hits[0] : undefined
    }
    for (const r of read.rows.filter((x) => !isControl(x))) {
      const have = ledgerBy.get(r.ledger.toLowerCase()) ?? ((r.group === 'Bank Accounts' || groupFromName(r.ledger) === 'Bank Accounts') ? sameBank(r.ledger) : undefined) ?? sameParty(r.ledger, r.group)
      // A Tally sub-group the Books do not keep ("Reserves & Surplus", "Provisions / Outstanding"): its parent group.
      const parent = r.group ? parentGroupOf(r.group) : null
      const g = have ? groupById.get(have.groupId) : r.group ? groupBy.get(r.group.toLowerCase()) ?? (parent ? groupBy.get(parent.toLowerCase()) : undefined) : undefined
      if (!g) { unknown.push(`${r.ledger} (row ${r.row})`); continue }
      // A balance sheet has assets and liabilities only: a line that would land on an income / expense ledger is asked.
      if (read.balanceSheet && have && g.affectsPL) { unknown.push(`${r.ledger} (an income / expense account in Books)`); continue }
      const name = have?.name ?? r.ledger, twin = taken.get(name.toLowerCase())
      if (twin) { conflicts.push(`${twin} and ${r.ledger} are one ledger in Books (${name})`); continue }
      taken.set(name.toLowerCase(), r.ledger)
      if (!g.affectsPL && !settle(name, signedOf(r), r.ledger)) continue
      plan.push({ ledger: have?.name ?? r.ledger, groupId: have ? null : g.id, paise: r.paise, type: r.type, pl: g.affectsPL })
    }
    if (unknown.length) return held(`The group (Sundry Debtors, Bank Accounts, Capital…) of ${unknown.length} ledger(s) cannot be told: ${unknown.slice(0, 8).join(', ')}. Add a Group column or put them under a group heading. Nothing was set`)
    // A bank the sheet prints as nil: Books' figure from a later statement is not its opening.
    for (const z of kind === 'trial_balance' ? [...(read.zero ?? []), ...(read.nil ?? []).map((x) => x.ledger)] : []) {
      const l = ledgerBy.get(z.toLowerCase()) ?? sameBank(z)
      if (l && auto.has(l.name.toLowerCase()) && !taken.has(l.name.toLowerCase())) { taken.set(l.name.toLowerCase(), z); settle(l.name, 0, z); plan.push({ ledger: l.name, groupId: null, paise: 0, type: 'dr', pl: false }) }
    }
    if (conflicts.length) return held(`${conflicts.length} ledger(s) already have a different opening balance in Books — not overwritten: ${conflicts.slice(0, 5).join('; ')}. Nothing was set`)

    // Old year's income / expenses → one P&L balance (profit = credit), as after a year-end close.
    const pl = plan.filter((p) => p.pl)
    const carry = plan.filter((p) => !p.pl)
    const profit = pl.reduce((n, p) => n + (p.type === 'cr' ? p.paise : -p.paise), 0)
    let created = 0
    for (const p of carry.filter((x) => x.groupId)) {
      await prisma.bookkeepingLedger.create({ data: { tallyCompanyId: company.id, name: p.ledger, groupId: p.groupId! } })
      created++
    }
    // The file's own "Profit & Loss A/c" line and this year's income / expenses are one balance.
    const plRow = carry.find((p) => p.ledger.toLowerCase() === PL_LEDGER.toLowerCase())
    let netProfit = profit
    if (plRow && profit) {
      netProfit = profit + (plRow.type === 'cr' ? plRow.paise : -plRow.paise)
      carry.splice(carry.indexOf(plRow), 1)
    }
    const rows: Record<string, unknown>[] = carry.map((p) => ({ ledger: p.ledger, amount: (p.paise / 100).toFixed(2), dr_cr: p.type }))
    if (plRow && profit) {
      // The file's P&L line and the year's income / expenses cancel out: no P&L opening at all.
      if (netProfit) rows.push({ ledger: PL_LEDGER, amount: (Math.abs(netProfit) / 100).toFixed(2), dr_cr: netProfit > 0 ? 'cr' : 'dr' })
    } else if (profit) {
      if (!ledgerBy.has(PL_LEDGER.toLowerCase())) {
        const cap = groupBy.get('capital account')
        await prisma.bookkeepingLedger.create({ data: { tallyCompanyId: company.id, name: PL_LEDGER, groupId: cap!.id } })
        created++
      }
      rows.push({ ledger: PL_LEDGER, amount: (Math.abs(profit) / 100).toFixed(2), dr_cr: profit > 0 ? 'cr' : 'dr' })
    }
    const asSet = () => rows.map((r) => ({ ledger: String(r.ledger), paise: Math.round(Number(r.amount) * 100), type: r.dr_cr as 'dr' | 'cr' }))
    const plNow = asSet().find((r) => r.ledger === PL_LEDGER)
    if (profit && plNow && !settle(PL_LEDGER, signedOf(plNow), PL_LEDGER)) return held(`${conflicts[0]}. Not overwritten; nothing was set`)
    if (kind === 'trial_balance') {
      // The sheet agrees by itself: any other opening in Books would break that. It is asked, never dropped or balanced.
      const listed = new Set(asSet().map((r) => r.ledger.toLowerCase()))
      const controlled = new Set(control().map((r) => groupFromHeading(r.ledger.replace(/\s*[(—-].*$/, '')) ?? r.group))
      const extra = booksLedgers.filter((l) => l.signed && !listed.has(l.name.toLowerCase()) && !(PARTY.has(l.group) && controlled.has(l.group)))
      if (extra.length) return held(`Books already has opening balances this sheet does not list: ${extra.slice(0, 5).map((l) => `${l.name} ${rs(Math.abs(l.signed))} ${l.signed < 0 ? 'cr' : 'dr'}${auto.has(l.name.toLowerCase()) ? ` (from its bank statement of ${auto.get(l.name.toLowerCase())!.day ? dmy(auto.get(l.name.toLowerCase())!.day!) : 'a later day'})` : ''}`).join('; ')}. Say what they were on ${read.asOf ? dmy(read.asOf) : 'that day'} (0 if nothing). Nothing was set`)
      const stock = await openingStockCtx(company.id), sheetStock = asSet().filter((r) => (booksLedgers.find((l) => l.name.toLowerCase() === r.ledger.toLowerCase())?.group ?? read.rows.find((x) => x.ledger.toLowerCase() === r.ledger.toLowerCase())?.group) === 'Stock-in-Hand')
      if (stock && sheetStock.length) return held(`Stock is ${rs(sheetStock.reduce((n, r) => n + signedOf(r), 0))} on the sheet, and the stock items in Books already open at ${rs(stock)}: setting both would count it twice. Tell us which one to keep. Nothing was set`)
    }
    // A party-wise list for a total the sheet gave as one line ("Sundry Debtors 1,20,000"): the parties take its place.
    let split = ''
    const lump = defaultGroup ? booksLedgers.find((l) => l.signed && l.group === defaultGroup && lumpOf(l.name) === defaultGroup) : undefined
    if (lump) {
      const listed = new Set(asSet().map((r) => r.ledger.toLowerCase()))
      const sum = asSet().reduce((n, r) => n + signedOf(r), 0) + partiesOf(defaultGroup!).filter((l) => !listed.has(l.name.toLowerCase())).reduce((n, l) => n + l.signed, 0)
      if (sum !== lump.signed) return held(`This list adds up to ${rs(Math.abs(sum))}, but ${lump.name} in the opening balances is ${rs(Math.abs(lump.signed))} (difference ${rs(Math.abs(sum - lump.signed))}). Nothing was set`)
      if (paper.get(lump.name.toLowerCase())?.signed !== lump.signed) return held(`${lump.name} ${rs(Math.abs(lump.signed))} was typed or confirmed by a person: clear it first if this list takes its place. Nothing was set`)
      rows.push({ ledger: lump.name, amount: '0.00', dr_cr: 'dr' })
      split = `the one-line ${lump.name} ${rs(Math.abs(lump.signed))} is now party-wise`
    }
    // The list's ledgers with no balance yet, under the group it prints: later entries then use the client's own names.
    for (const x of kind === 'trial_balance' ? read.nil ?? [] : []) {
      const g = groupBy.get(x.group.toLowerCase()) ?? groupBy.get(parentGroupOf(x.group)?.toLowerCase() ?? '')
      if (!g || ledgerBy.has(x.ledger.toLowerCase()) || carry.some((p) => p.ledger.toLowerCase() === x.ledger.toLowerCase())) continue
      const made = await prisma.bookkeepingLedger.create({ data: { tallyCompanyId: company.id, name: x.ledger, groupId: g.id } })
      ledgerBy.set(x.ledger.toLowerCase(), { ...made, openingBalancePaise: 0, openingBalanceType: 'dr' } as never)
      created++
    }
    const set = asSet()
    const before = new Map(booksLedgers.map((l) => [l.name.toLowerCase(), l.signed]))
    const unchanged = !move && !rebase && !created && set.every((r) => (before.get(r.ledger.toLowerCase()) ?? 0) === signedOf(r))
    await BookkeepingDataService.commitImport(session(firmId), company.id, 'opening_balances', rows)
    const billWise = await setOpeningBills(company.id, read, carry.map((p) => p.ledger), previousDay(company.booksBeginFrom), documentId ?? null)
    const yearEnd = Number(company.booksBeginFrom.slice(5, 7)) === company.fyBeginMonth
    const total = carry.reduce((n, p) => n + (p.type === 'dr' ? p.paise : 0), 0)
    const note = [
      unchanged ? `Already set: Books has these ${rows.length} opening balance(s), nothing was added twice` : `${moved}${rows.length} opening balance(s) set in Books as on the day before ${company.booksBeginFrom}`,
      ...replaced.map((x) => `${x.ledger}: ${rs(Math.abs(x.now))} from this sheet takes the place of ${rs(Math.abs(x.was))} that Books took from ${x.day === company.booksBeginFrom ? `its bank statement of the same day — the two differ by ${rs(Math.abs(x.now - x.was))}: check cheques not yet cleared` : x.day ? `a bank statement starting ${dmy(x.day)}` : 'a bank statement'}`),
      split,
      created ? `${created} ledger(s) created` : '',
      profit ? `${yearEnd ? "last year's" : "this year's"} ${profit > 0 ? 'profit' : 'loss'}${yearEnd ? '' : ` up to ${dmy(previousDay(company.booksBeginFrom))}`} ${rs(Math.abs(profit))} carried to ${PL_LEDGER}${yearEnd ? '' : ' (the Profit & Loss report shows the months from the start date only)'}` : '',
      billWise.note || (kind !== 'trial_balance' ? 'party-wise totals only (the list has no bill numbers)' : ''),
      ...control().map((c) => `${c.ledger.replace(/\s*[(—-].*$/, '')} ${rs(c.paise)} ${c.type}: set party-wise from the debtors / creditors list (not as one line)`),
    ].filter(Boolean).join(' · ')
    // Where every opening came from: the paper, its date, the day the balances count from, and what each took the place of.
    if (!unchanged) await writeAudit({ actorUserId: null, action: OPENINGS_SET, entityType: 'company', entityId: company.id, before: { rows: replaced.map((x) => ({ ledger: x.ledger, paise: Math.abs(x.was), type: x.was < 0 ? 'cr' : 'dr', day: x.day, from: 'bank statement' })) },
      after: { by: AUTO_BOOKS_ACTOR, documentId: documentId ?? null, file: await fileNameCtx(documentId), kind: read.balanceSheet ? 'balance_sheet' : kind, asOf: read.asOf ?? previousDay(company.booksBeginFrom), effectiveFrom: company.booksBeginFrom, rows: set } })
    return { state: 'set', ledgers: rows.length, totalPaise: total, note, created, profitPaise: profit, rows: set, ...(balances ? { balances } : {}) }
  }).catch((e: unknown) => { if (e instanceof NotSet) return e.outcome; throw e })
  if (rebase && done.state === 'set') await afterRebase(firmId, clientId, rebase)
  return done
}

async function booksLedgersCtx(companyId: string): Promise<BooksLedger[]> {
  const ls = await prisma.bookkeepingLedger.findMany({ where: { tallyCompanyId: companyId, ...alive }, select: { id: true, name: true, openingBalancePaise: true, openingBalanceType: true, group: { select: { name: true } } } })
  return ls.map((l) => ({ id: l.id, name: l.name, group: l.group?.name ?? '', signed: signedOf({ paise: toNum(l.openingBalancePaise), type: l.openingBalanceType }) }))
}
async function openingStockCtx(companyId: string): Promise<number> {
  const { openingStockValue } = await import('./engine/inventory')
  return openingStockValue(companyId, null)
}
async function fileNameCtx(documentId: string | null | undefined): Promise<string | null> {
  if (!documentId) return null
  const [d] = await rawTx().select({ name: clientDocuments.fileName }).from(clientDocuments).where(eq(clientDocuments.id, documentId))
  return d?.name ?? null
}

/**
 * The bills behind each party's opening (a bill-wise debtors / creditors list), kept as bill-wise openings so receipts
 * and payments settle them bill by bill. A party's bills are kept only when every one of its lines has a bill number
 * and they add up to its opening; otherwise its balance stays on account and that is said. Safe to run again: a bill
 * already kept with the same figure is left as it is; one with a different figure is reported, never overwritten.
 */
async function setOpeningBills(companyId: string, read: OpeningRead, setLedgers: string[], asOf: string, documentId: string | null): Promise<{ note: string }> {
  if (!read.bills.length) return { note: '' }
  const ledgers = await prisma.bookkeepingLedger.findMany({ where: { tallyCompanyId: companyId, ...alive }, select: { id: true, name: true } })
  const idOf = new Map(ledgers.map((l) => [l.name.toLowerCase(), l.id]))
  const wanted = new Set(setLedgers.map((n) => n.toLowerCase()))
  let kept = 0
  const partial: string[] = [], differ: string[] = []
  for (const row of read.rows) {
    const key = row.ledger.toLowerCase()
    const ledgerId = idOf.get(key)
    if (!ledgerId || !wanted.has(key)) continue
    const bills = read.bills.filter((b) => b.ledger.toLowerCase() === key)
    if (!bills.length) continue
    const net = bills.reduce((n, b) => n + (b.type === 'dr' ? b.paise : -b.paise), 0)
    if (net !== (row.type === 'dr' ? row.paise : -row.paise)) { partial.push(row.ledger); continue }
    for (const b of bills) {
      const have = await prisma.bookkeepingOpeningBill.findFirst({ where: { tallyCompanyId: companyId, ledgerId, billRef: b.billRef }, select: { amountPaise: true, type: true } })
      if (have) {
        if (toNum(have.amountPaise) !== b.paise || have.type !== b.type) differ.push(`${row.ledger} bill ${b.billRef}`)
        continue
      }
      await prisma.bookkeepingOpeningBill.create({ data: { tallyCompanyId: companyId, ledgerId, billRef: b.billRef, billDate: b.billDate, dueDate: b.dueDate, asOf, amountPaise: b.paise, type: b.type, sourceDocumentId: documentId } })
      kept++
    }
  }
  return {
    note: [
      kept ? `${kept} pending bill(s) kept bill-wise` : '',
      partial.length ? `bill-wise detail not kept for ${partial.slice(0, 5).join(', ')} (its bills do not add up to its balance or some lines have no bill number — on account)` : '',
      differ.length ? `${differ.length} bill(s) already kept with a different figure (not overwritten): ${differ.slice(0, 5).join('; ')}` : '',
    ].filter(Boolean).join(' · '),
  }
}

export { AUTO_BOOKS_ACTOR }

/**
 * A customer / supplier statement of account whose closing date is the day before the books begin: its closing
 * balance is that party's opening — set through the same opening-balance checks as a debtors / creditors list.
 * Any other date (a later statement, or one from before), no Books yet, or no "who owes whom": null — the statement
 * is only reconciled. Never creates the Books company and never moves its start date.
 */
export async function partyOpeningFromStatement(
  firmId: string, clientId: string, clientName: string,
  s: { party: string; asOf: string | null; closingPaise: number | null; side: 'party_owes_business' | 'business_owes_party' | '' },
): Promise<OpeningOutcome | null> {
  if (!s.party.trim() || !s.asOf || s.closingPaise == null || !s.side) return null;
  const co = await findCompany(firmId, clientId);
  if (!co || dayAfter(s.asOf) !== co.booksBeginFrom) return null;
  const amount = (Math.abs(s.closingPaise) / 100).toFixed(2);
  const debtor = s.side === 'party_owes_business';
  const rows = [[`Opening balances as on ${s.asOf}`], ['Particulars', 'Debit', 'Credit'], [s.party.trim(), debtor ? amount : '', debtor ? '' : amount]];
  return fileOpeningBalances(firmId, clientId, clientName, [{ rows }], debtor ? 'debtors' : 'creditors', s.asOf, true);
}

/**
 * A party's position in Books as on a day (for a statement of account): its ledger, what it owes / is owed, and its
 * open bills (bill-wise openings included). Null when the client has no Books or no party ledger of that name.
 */
export async function partyBooksPosition(firmId: string, clientId: string, party: string, asOf: string | null): Promise<{ ledger: string; side: 'receivable' | 'payable'; totalPaise: number; bills: { ref: string; pendingPaise: number }[] } | null> {
  if (!party.trim()) return null
  const co = await findCompany(firmId, clientId)
  if (!co) return null
  const { businessNameMatches } = await import('@ledgerlens/core/extraction/bill')
  const { BookkeepingReportService } = await import('./services/BookkeepingReportService')
  return inBooks(firmId, async () => {
    for (const side of ['receivable', 'payable'] as const) {
      const out = await BookkeepingReportService.outstandings(session(firmId), co.id, { side, asOf: asOf ?? undefined })
      const p = out.parties.find((x: { ledger_name: string }) => businessNameMatches(x.ledger_name, party))
      if (p) return { ledger: p.ledger_name, side, totalPaise: p.total_paise, bills: p.bills.map((b: { bill_ref: string; pending_paise: number }) => ({ ref: b.bill_ref, pendingPaise: b.pending_paise })) }
    }
    return null
  })
}

/**
 * The client's own liability ledgers (Outstanding Expenses, provisions — not customers / suppliers, not taxes) whose
 * opening balance owed is exactly this amount. Used only to ASK about an unexplained bank payment of the same amount:
 * an equal amount alone never decides where a payment goes.
 */
export async function openingLiabilitiesOf(firmId: string, clientId: string, amountPaise: number): Promise<string[]> {
  const co = await findCompany(firmId, clientId);
  if (!co) return [];
  return inBooks(firmId, async () => {
    const groups = await prisma.bookkeepingGroup.findMany({ where: { tallyCompanyId: co.id, ...alive }, select: { id: true, name: true } });
    const ok = new Set(groups.filter((g) => /current liabilities|provisions|outstanding/i.test(g.name) && !/creditors|duties|tax/i.test(g.name)).map((g) => g.id));
    const ls = await prisma.bookkeepingLedger.findMany({ where: { tallyCompanyId: co.id, ...alive, openingBalancePaise: amountPaise }, select: { name: true, groupId: true, openingBalanceType: true } });
    return ls.filter((l) => ok.has(l.groupId) && String(l.openingBalanceType ?? '').toLowerCase() === 'cr' && !/suspense|tds|gst|salary|pf|esi/i.test(l.name)).map((l) => l.name);
  });
}

/**
 * The one tax ledger the books opened with that a challan of this tax and amount pays ("GST Payable (Oct 2026)"), when it
 * is not the plain payable ledger itself. Null when there is none, or more than one.
 */
export async function openingTaxLedger(firmId: string, clientId: string, tax: string, amountPaise: number): Promise<string | null> {
  const co = await findCompany(firmId, clientId);
  const word: Record<string, RegExp> = { gst: /\bgst\b/i, tds: /\btds\b/i, pf: /\b(pf|epf|provident)\b/i, esi: /\besic?\b/i, professional_tax: /\bprofessional tax\b/i };
  if (!co || !word[tax]) return null;
  return inBooks(firmId, async () => {
    const ls = await prisma.bookkeepingLedger.findMany({ where: { tallyCompanyId: co.id, ...alive, openingBalancePaise: amountPaise }, select: { name: true, openingBalanceType: true } });
    const hits = ls.filter((l) => String(l.openingBalanceType ?? '').toLowerCase() === 'cr' && word[tax]!.test(l.name) && /payable|due|liabilit/i.test(l.name) && !/input|receivable|reverse/i.test(l.name));
    return hits.length === 1 && !/^(gst|tds|pf|esi|professional tax) payable$/i.test(hits[0]!.name) ? hits[0]!.name : null;
  });
}

/** What is still owed on a liability the books opened with, and the day they opened. */
export async function openingStillOwed(firmId: string, clientId: string, ledger: string): Promise<{ paise: number; since: string | null }> {
  const co = await findCompany(firmId, clientId);
  if (!co) return { paise: 0, since: null };
  return inBooks(firmId, async () => {
    const { ledgerBalances } = await import('./engine/balances');
    const row = (await ledgerBalances(co.id, {})).find((l) => l.ledgerName === ledger);
    const c = await prisma.bookkeepingCompany.findFirst({ where: { id: co.id }, select: { booksBeginFrom: true } });
    return { paise: Math.max(-(row?.closingPaise ?? 0), 0), since: c?.booksBeginFrom ? String(c.booksBeginFrom).slice(0, 10) : null };
  });
}
