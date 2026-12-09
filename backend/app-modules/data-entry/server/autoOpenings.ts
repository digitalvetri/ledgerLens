/**
 * Client Documents → Books opening balances: a previous-year trial balance / balance sheet / opening-balance sheet,
 * or a debtors / creditors list, sets each ledger's opening balance in the client's AuditOS Books company through the
 * existing import (BookkeepingDataService 'opening_balances').
 *
 * Never forced: an unbalanced trial balance, a ledger whose group cannot be told, a date that does not match the
 * books, or a ledger that already has a different opening typed by a person — the whole file is held with the exact
 * reason and nothing changes. Income / expense balances of the old year are not carried forward: their net goes to
 * "Profit & Loss A/c" (under Capital Account), as a closed year's profit does. Safe to run again.
 */
import { CONTROL_ROW, groupFromName, readOpeningBalances, type OpeningRead } from '@ledgerlens/core/trial-balance';
import { prisma, alive } from './lib/prisma';
import { toNum } from './lib/money';
import { writeAudit } from './lib/audit';
import { AUTO_BOOKS_ACTOR, createCompany, findCompany, inBooks, session } from './autoBooks';
import { BookkeepingDataService } from './services/BookkeepingDataService';

export interface OpeningOutcome {
  state: 'set' | 'held' | 'reconciled'; ledgers: number; totalPaise: number; note: string; created?: number; profitPaise?: number;
  /** a current outstanding list (dated on / after the books begin), compared with Books — never set as openings */
  recon?: { rows: number; matched: number; missing: string[]; mismatched: string[] };
}

const previousDay = (iso: string) => new Date(Date.parse(`${iso}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
const dayAfter = (iso: string) => new Date(Date.parse(`${iso}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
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
): Promise<OpeningOutcome> {
  const held = (note: string): OpeningOutcome => ({ state: 'held', ledgers: 0, totalPaise: 0, note });
  const defaultGroup = kind === 'debtors' ? 'Sundry Debtors' : kind === 'creditors' ? 'Sundry Creditors' : null;
  const read: OpeningRead | undefined = sheets.map((s) => readOpeningBalances(s.rows, { defaultGroup })).find((r) => r.rows.length);
  if (read && !read.asOf && asOfHint) read.asOf = asOfHint;
  // A debtors / creditors list with no date at all is never taken as openings unless it says it is the opening list:
  // it could just as well be a current list.
  if (read && !read.asOf && kind !== 'trial_balance' && !opening) {
    return held('The date this list is "as on" is not on the file or in its name: tell us the date (e.g. 30-09-2026). Nothing was set');
  }
  if (!read) return held('No ledger balances found: the sheet needs a Particulars / Ledger column and Debit + Credit (or Amount) columns');
  if (kind === 'trial_balance' && read.totals.dr !== read.totals.cr) {
    return held(`The trial balance does not agree: debit ${rs(read.totals.dr)} vs credit ${rs(read.totals.cr)} (difference ${rs(Math.abs(read.totals.dr - read.totals.cr))}). Nothing was set — send the corrected trial balance`);
  }

  let co = await findCompany(firmId, clientId);
  if (!co) {
    if (!read.asOf) return held('The date these balances are "as on" is not on the file: tell us the date (e.g. 31-03-2026)');
    await createCompany(firmId, clientId, clientName, dayAfter(read.asOf), true);
    co = await findCompany(firmId, clientId);
    if (!co) throw new Error('Books company was not created');
  }
  const company = co;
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
  // Books made automatically from the first entries begin with their financial year (01-04). When the openings are
  // as on a later day, nothing in Books is dated before it and no opening was typed, the books really begin the day
  // after the openings: the start date is moved to it — said in the note and kept in the audit log, never silently.
  let moved = '';
  if (read.asOf && dayAfter(read.asOf) > company.booksBeginFrom) {
    const begin = dayAfter(read.asOf);
    const [before, typed] = await inBooks(firmId, () => Promise.all([
      prisma.bookkeepingVoucher.count({ where: { tallyCompanyId: company.id, ...alive, date: { lt: begin } } }),
      prisma.bookkeepingLedger.count({ where: { tallyCompanyId: company.id, ...alive, NOT: { openingBalancePaise: 0 } } }),
    ]));
    if (!before && !typed) {
      await inBooks(firmId, () => prisma.bookkeepingCompany.update({ where: { id: company.id }, data: { booksBeginFrom: begin } }));
      await inBooks(firmId, () => writeAudit({ actorUserId: null, action: 'company.books_begin_moved', entityType: 'company', entityId: company.id, before: { booksBeginFrom: company.booksBeginFrom }, after: { booksBeginFrom: begin, by: AUTO_BOOKS_ACTOR, reason: `opening balances as on ${read.asOf}` } })).catch(() => undefined);
      moved = `Books start date moved from ${company.booksBeginFrom} to ${begin} to match these openings (nothing in Books was dated before it). `;
      company.booksBeginFrom = begin;
    }
  }
  if (read.asOf && dayAfter(read.asOf) !== company.booksBeginFrom) {
    // Never moved silently: the books' start date stays as it is and a person decides.
    return held(dayAfter(read.asOf) > company.booksBeginFrom
      ? `These balances are as on ${read.asOf}, but the books begin on ${company.booksBeginFrom}: balances in the middle of the year cannot be openings. Either change the books' start date to ${dayAfter(read.asOf)} (Books → company settings) if the books really begin then, or send the balances as on ${previousDay(company.booksBeginFrom)}. Nothing was set`
      : `These balances are as on ${read.asOf}, before the books begin on ${company.booksBeginFrom}: send the balances as on ${previousDay(company.booksBeginFrom)}. Nothing was set`);
  }

  return inBooks(firmId, async () => {
    const groups = await prisma.bookkeepingGroup.findMany({ where: { tallyCompanyId: company.id, ...alive }, select: { id: true, name: true, affectsPL: true } })
    const groupBy = new Map(groups.map((g) => [g.name.toLowerCase(), g]))
    const ledgers = await prisma.bookkeepingLedger.findMany({
      where: { tallyCompanyId: company.id, ...alive },
      select: { id: true, name: true, groupId: true, openingBalancePaise: true, openingBalanceType: true },
    })
    const ledgerBy = new Map(ledgers.map((l) => [l.name.toLowerCase(), l]))
    const groupById = new Map(groups.map((g) => [g.id, g]))

    const unknown: string[] = [], conflicts: string[] = []
    const plan: { ledger: string; groupId: string | null; paise: number; type: 'dr' | 'cr'; pl: boolean }[] = []
    // A group total kept as one line ("Sundry Debtors (see sheet)"): its parties come from the debtors / creditors
    // list, so it is not a ledger of its own — it is kept only to tell whether the list agrees with it.
    const control = read.rows.filter((r) => CONTROL_ROW.test(r.ledger))
    // A bank named differently in the file ("XYZ Bank A/c XXXXXXXX4521") is the client's bank ledger with the same
    // last 4 digits — never a second bank ledger.
    const banks = ledgers.filter((l) => groupById.get(l.groupId)?.name === 'Bank Accounts')
    const sameBank = (name: string) => {
      const d = name.match(/(\d{4})\D*$/)?.[1]
      const hits = d ? banks.filter((b) => b.name.match(/(\d{4})\D*$/)?.[1] === d) : []
      return hits.length === 1 ? hits[0] : undefined
    }
    for (const r of read.rows.filter((x) => !CONTROL_ROW.test(x.ledger))) {
      const have = ledgerBy.get(r.ledger.toLowerCase()) ?? ((r.group === 'Bank Accounts' || groupFromName(r.ledger) === 'Bank Accounts') ? sameBank(r.ledger) : undefined)
      const g = have ? groupById.get(have.groupId) : r.group ? groupBy.get(r.group.toLowerCase()) : undefined
      if (!g) { unknown.push(`${r.ledger} (row ${r.row})`); continue }
      if (have && toNum(have.openingBalancePaise) && (toNum(have.openingBalancePaise) !== r.paise || have.openingBalanceType !== r.type)) {
        conflicts.push(`${r.ledger}: Books has ${rs(toNum(have.openingBalancePaise))} ${have.openingBalanceType}, the file says ${rs(r.paise)} ${r.type}`)
        continue
      }
      plan.push({ ledger: have?.name ?? r.ledger, groupId: have ? null : g.id, paise: r.paise, type: r.type, pl: g.affectsPL })
    }
    if (unknown.length) return held(`The group (Sundry Debtors, Bank Accounts, Capital…) of ${unknown.length} ledger(s) cannot be told: ${unknown.slice(0, 8).join(', ')}. Add a Group column or put them under a group heading. Nothing was set`)
    if (conflicts.length) return held(`${conflicts.length} ledger(s) already have a different opening balance in Books (typed by a person — not overwritten): ${conflicts.slice(0, 5).join('; ')}`)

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
    await BookkeepingDataService.commitImport(session(firmId), company.id, 'opening_balances', rows)
    const total = carry.reduce((n, p) => n + (p.type === 'dr' ? p.paise : 0), 0)
    const note = [
      `${moved}${rows.length} opening balance(s) set in Books as on the day before ${company.booksBeginFrom}`,
      created ? `${created} ledger(s) created` : '',
      profit ? `last year's ${profit > 0 ? 'profit' : 'loss'} ${rs(Math.abs(profit))} carried to ${PL_LEDGER}` : '',
      kind !== 'trial_balance' ? `party-wise totals only (bill-wise detail is not set as openings)` : '',
      ...control.map((c) => `${c.ledger.replace(/\s*[(—-].*$/, '')} ${rs(c.paise)} ${c.type}: set party-wise from the debtors / creditors list (not as one line)`),
    ].filter(Boolean).join(' · ')
    return { state: 'set', ledgers: rows.length, totalPaise: total, note, created, profitPaise: profit }
  })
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
