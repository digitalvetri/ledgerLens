import { prisma, alive } from '../lib/prisma'
import { ApiError } from '../lib/http'
import type { Session } from '../lib/auth'
import { BookkeepingCompanyService } from './BookkeepingCompanyService'
import { BookkeepingLedgerService } from './BookkeepingLedgerService'
import { ledgerBalances } from '../engine/balances'
import { daysBetween } from '../engine/primitives'
import { entryNums, statementLineNums } from '../engine/paise'
import { toNum } from '../lib/money'
import { statementOpeningPaise, type OpeningResult, type StatementRow } from '../engine/statementOpening'

/**
 * BookkeepingBankingService — bank accounts, the bank book, statement import
 * and reconciliation.
 *
 * Reconciliation NEVER changes an amount. Matching a statement line to a
 * voucher entry records the bank date and who matched it; the book figure
 * stays exactly what the voucher says. A difference between book and
 * statement is reported, not "corrected".
 */

const ACTIVE = { status: 'active', ...alive }

/**
 * Every statement upload marks the bank ledger's opening balance, so the bank book, running balances and the
 * reconciliation start from the bank's real figure. The EARLIEST statement decides it: an upload counts only when
 * it starts before every line already imported for this bank. The ledger opening (at the start of the books) is
 * set so that the books' balance on the day before the statement starts equals the statement's opening:
 *   ledger opening = statement opening − (book movement on this ledger before that day).
 * A closed year (or anything else that refuses the change) never fails the import: it comes back as 'skipped'.
 */
async function setOpeningFromStatement(session: Session, companyId: string, bankLedgerId: string, rows: StatementRow[], earliestBefore: string | null): Promise<OpeningResult> {
  const st = statementOpeningPaise(rows)
  if (!st) return { status: 'skipped', reason: 'The statement has no balance column, so its opening balance is not known. Enter the opening on the bank ledger.' }
  if (earliestBefore !== null && st.date >= earliestBefore) return { status: 'unchanged', statement_opening_paise: st.paise, as_of: st.date }
  const [ledger, prior] = await Promise.all([
    prisma.bookkeepingLedger.findFirst({ where: { id: bankLedgerId, tallyCompanyId: companyId, ...alive }, select: { openingBalancePaise: true, openingBalanceType: true } }),
    prisma.bookkeepingVoucherEntry.groupBy({
      by: ['entryType'],
      where: { tallyCompanyId: companyId, ledgerId: bankLedgerId, voucher: { ...ACTIVE, date: { lt: st.date } } },
      _sum: { amountPaise: true },
    }),
  ])
  if (!ledger) return { status: 'skipped', reason: 'Bank ledger not found.' }
  const moved = prior.reduce((n, g) => n + (g.entryType === 'dr' ? 1 : -1) * toNum(g._sum.amountPaise ?? 0), 0)
  const signed = st.paise - moved
  const prevPaise = toNum(ledger.openingBalancePaise)
  const prevType = ledger.openingBalanceType === 'cr' ? 'cr' : 'dr'
  const prevSigned = prevType === 'cr' ? -prevPaise : prevPaise
  if (prevSigned === signed) return { status: 'unchanged', statement_opening_paise: st.paise, as_of: st.date }
  const opening_type = signed < 0 ? 'cr' : 'dr'
  try {
    await BookkeepingLedgerService.update(session, companyId, bankLedgerId, { openingBalancePaise: Math.abs(signed), openingBalanceType: opening_type })
  } catch (e) {
    return { status: 'skipped', reason: e instanceof Error ? e.message : 'The opening balance could not be changed.' }
  }
  return { status: 'set', opening_paise: Math.abs(signed), opening_type, statement_opening_paise: st.paise, as_of: st.date, previous_paise: prevPaise, previous_type: prevType }
}

async function bankLedgerOf(companyId: string, bankLedgerId: string) {
  const l = await prisma.bookkeepingLedger.findFirst({
    where: { id: bankLedgerId, tallyCompanyId: companyId, ...alive },
    select: { id: true, name: true, group: { select: { name: true } } },
  })
  if (!l) throw ApiError.notFound('No such bank ledger.')
  return l
}

export const BookkeepingBankingService = {
  /** Every ledger under Bank Accounts, with its book balance. */
  async listAccounts(session: Session, companyId: string, asOf?: string | null) {
    await BookkeepingCompanyService.requireOwned(session, companyId)
    const balances = (await ledgerBalances(companyId, { to: asOf ?? null }))
      .filter((b) => b.primaryGroupName === 'Bank Accounts')
    const details = await prisma.bookkeepingLedger.findMany({
      where: { id: { in: balances.map((b) => b.ledgerId) } },
      select: { id: true, bankAccountName: true, bankAccountNumber: true, bankIfsc: true },
    })
    const byId = new Map(details.map((d) => [d.id, d]))
    const unmatched = await prisma.bookkeepingBankStatementLine.groupBy({
      by: ['bankLedgerId'],
      where: { tallyCompanyId: companyId, status: 'unmatched', ...alive },
      _count: { _all: true },
    })
    const unmatchedBy = new Map(unmatched.map((u) => [u.bankLedgerId, u._count._all]))
    return balances.map((b) => ({
      ledger_id: b.ledgerId,
      ledger_name: b.ledgerName,
      account_name: byId.get(b.ledgerId)?.bankAccountName ?? null,
      account_number: byId.get(b.ledgerId)?.bankAccountNumber ?? null,
      ifsc: byId.get(b.ledgerId)?.bankIfsc ?? null,
      book_balance_paise: b.closingPaise,
      has_entries: b.openingPaise !== 0 || b.debitPaise !== 0 || b.creditPaise !== 0,
      unmatched_statement_lines: unmatchedBy.get(b.ledgerId) ?? 0,
    }))
  },

  /**
   * Bank book — every posted movement on a bank ledger with its
   * reconciliation state. `unreconciledPaise` is the classic bank-recon
   * reconciling item: cheques issued or deposits not yet in the statement.
   */
  async bankBook(session: Session, companyId: string, bankLedgerId: string, filter: { from?: string | null; to?: string | null } = {}) {
    await BookkeepingCompanyService.requireOwned(session, companyId)
    const ledger = await bankLedgerOf(companyId, bankLedgerId)
    const [balance] = await ledgerBalances(companyId, { ...filter, ledgerIds: [bankLedgerId] })
    const entries = await prisma.bookkeepingVoucherEntry.findMany({
      where: {
        tallyCompanyId: companyId, ledgerId: bankLedgerId,
        voucher: {
          ...ACTIVE,
          ...(filter.from || filter.to
            ? { date: { ...(filter.from ? { gte: filter.from } : {}), ...(filter.to ? { lte: filter.to } : {}) } }
            : {}),
        },
      },
      select: {
        id: true, entryType: true, amountPaise: true, bankDate: true, reconciledAt: true, bankStatementLineId: true,
        voucher: { select: { id: true, date: true, voucherNumber: true, voucherTypeCode: true, narration: true, partyLedger: { select: { name: true } } } },
      },
      orderBy: [{ voucher: { date: 'asc' } }],
    }).then((rs) => rs.map(entryNums))
    let running = balance.openingPaise
    const rows = entries.map((e) => {
      running += e.entryType === 'dr' ? e.amountPaise : -e.amountPaise
      return {
        entry_id: e.id,
        voucher_id: e.voucher.id,
        date: e.voucher.date,
        voucher_number: e.voucher.voucherNumber,
        voucher_type_code: e.voucher.voucherTypeCode,
        particulars: e.voucher.partyLedger?.name ?? e.voucher.narration ?? '—',
        deposit_paise: e.entryType === 'dr' ? e.amountPaise : 0,
        withdrawal_paise: e.entryType === 'cr' ? e.amountPaise : 0,
        running_balance_paise: running,
        bank_date: e.bankDate,
        reconciled: Boolean(e.reconciledAt),
        statement_line_id: e.bankStatementLineId,
      }
    })
    return {
      ledger: { id: ledger.id, name: ledger.name },
      opening_paise: balance.openingPaise,
      closing_paise: balance.closingPaise,
      rows,
      reconciled_paise: rows.filter((r) => r.reconciled).reduce((s, r) => s + r.deposit_paise - r.withdrawal_paise, 0),
      unreconciled_paise: rows.filter((r) => !r.reconciled).reduce((s, r) => s + r.deposit_paise - r.withdrawal_paise, 0),
    }
  },

  /** Import statement lines. Duplicate rows (same date+ref+amount) are skipped. */
  async importStatement(session: Session, companyId: string, bankLedgerId: string, rows: {
    date: string; description: string; refNumber?: string | null; debitPaise?: number; creditPaise?: number; balancePaise?: number | null
  }[]) {
    await BookkeepingCompanyService.requireOwned(session, companyId)
    await bankLedgerOf(companyId, bankLedgerId)
    const batch = `imp-${Date.now()}`
    const existing = await prisma.bookkeepingBankStatementLine.findMany({
      where: { tallyCompanyId: companyId, bankLedgerId, ...alive },
      select: { date: true, refNumber: true, debitPaise: true, creditPaise: true, description: true },
    }).then((rs) => rs.map(statementLineNums))
    const earliestBefore = existing.reduce<string | null>((m, e) => (m === null || e.date < m ? e.date : m), null)
    const seen = new Set(existing.map((e) => `${e.date}|${e.refNumber ?? ''}|${e.debitPaise}|${e.creditPaise}|${e.description}`))
    const fresh: typeof rows = []
    let duplicates = 0
    for (const r of rows) {
      const key = `${r.date}|${r.refNumber ?? ''}|${r.debitPaise ?? 0}|${r.creditPaise ?? 0}|${r.description}`
      if (seen.has(key)) { duplicates++; continue }
      seen.add(key)
      fresh.push(r)
    }
    if (fresh.length) {
      await prisma.bookkeepingBankStatementLine.createMany({
        data: fresh.map((r) => ({
          tallyCompanyId: companyId, bankLedgerId,
          date: r.date, description: r.description, refNumber: r.refNumber ?? null,
          debitPaise: r.debitPaise ?? 0, creditPaise: r.creditPaise ?? 0,
          balancePaise: r.balancePaise ?? null, importBatch: batch,
        })),
      })
    }
    const opening = await setOpeningFromStatement(session, companyId, bankLedgerId, rows, earliestBefore)
    return { imported: fresh.length, duplicates_skipped: duplicates, import_batch: batch, opening }
  },

  async listStatementLines(session: Session, companyId: string, bankLedgerId: string, filter: { status?: string; from?: string; to?: string } = {}) {
    await BookkeepingCompanyService.requireOwned(session, companyId)
    const rows = await prisma.bookkeepingBankStatementLine.findMany({
      where: {
        tallyCompanyId: companyId, bankLedgerId, ...alive,
        ...(filter.status && filter.status !== 'all' ? { status: filter.status } : {}),
        ...(filter.from || filter.to
          ? { date: { ...(filter.from ? { gte: filter.from } : {}), ...(filter.to ? { lte: filter.to } : {}) } }
          : {}),
      },
      include: { entry: { select: { id: true, voucherId: true, voucher: { select: { voucherNumber: true, partyLedger: { select: { name: true } } } } } } },
      orderBy: [{ date: 'asc' }],
    })
    return rows.map((r) => ({
      id: r.id, date: r.date, description: r.description, ref_number: r.refNumber,
      debit_paise: toNum(r.debitPaise), credit_paise: toNum(r.creditPaise), balance_paise: toNum(r.balancePaise),
      status: r.status, matched_entry_id: r.entry?.id ?? null,
      matched_voucher_id: r.entry?.voucherId ?? null,
      matched_voucher_number: r.entry?.voucher.voucherNumber ?? null,
      matched_party_name: r.entry?.voucher.partyLedger?.name ?? null,
    }))
  },

  /**
   * Candidate book entries for a statement line: same direction, same
   * amount, within a window of days. Suggestions only — a human confirms.
   */
  async suggestMatches(session: Session, companyId: string, statementLineId: string, windowDays = 7) {
    await BookkeepingCompanyService.requireOwned(session, companyId)
    const row = await prisma.bookkeepingBankStatementLine.findFirst({ where: { id: statementLineId, tallyCompanyId: companyId, ...alive } })
    if (!row) throw ApiError.notFound('No such statement line.')
    const line = statementLineNums(row)
    const wantType = line.debitPaise > 0 ? 'cr' : 'dr' // a bank debit is money leaving = credit in books
    const amount = line.debitPaise > 0 ? line.debitPaise : line.creditPaise
    const candidates = await prisma.bookkeepingVoucherEntry.findMany({
      where: {
        tallyCompanyId: companyId, ledgerId: line.bankLedgerId, entryType: wantType,
        amountPaise: amount, bankStatementLineId: null, voucher: ACTIVE,
      },
      select: {
        id: true, amountPaise: true,
        voucher: { select: { id: true, date: true, voucherNumber: true, narration: true, partyLedger: { select: { name: true } } } },
      },
      take: 25,
    })
    return candidates
      .map((c) => ({
        entry_id: c.id,
        voucher_id: c.voucher.id,
        voucher_number: c.voucher.voucherNumber,
        date: c.voucher.date,
        party_name: c.voucher.partyLedger?.name ?? null,
        narration: c.voucher.narration,
        amount_paise: toNum(c.amountPaise),
        day_gap: Math.abs(daysBetween(c.voucher.date, line.date)),
      }))
      .filter((c) => c.day_gap <= windowDays)
      .sort((a, b) => a.day_gap - b.day_gap)
  },

  async match(session: Session, companyId: string, statementLineId: string, entryId: string) {
    await BookkeepingCompanyService.requireOwned(session, companyId)
    return prisma.$transaction(async (tx) => {
      const line = await tx.bookkeepingBankStatementLine.findFirst({ where: { id: statementLineId, tallyCompanyId: companyId, ...alive } })
      if (!line) throw ApiError.notFound('No such statement line.')
      if (line.status === 'matched') throw ApiError.conflict('already_matched', 'This statement line is already matched.')
      const entry = await tx.bookkeepingVoucherEntry.findFirst({ where: { id: entryId, tallyCompanyId: companyId, ledgerId: line.bankLedgerId } })
      if (!entry) throw ApiError.notFound('No such bank entry on this account.')
      if (entry.bankStatementLineId) throw ApiError.conflict('already_matched', 'That book entry is already reconciled.')
      const bookAmount = toNum(entry.entryType === 'dr' ? entry.amountPaise : -entry.amountPaise)
      const stmtAmount = toNum(line.creditPaise - line.debitPaise)
      if (bookAmount !== stmtAmount) {
        throw ApiError.unprocessable('amount_mismatch', 'The statement line and the book entry are for different amounts.')
      }
      await tx.bookkeepingVoucherEntry.update({
        where: { id: entryId },
        data: { bankStatementLineId: statementLineId, bankDate: line.date, reconciledAt: new Date(), reconciledByUserId: session.userId },
      })
      await tx.bookkeepingBankStatementLine.update({
        where: { id: statementLineId },
        data: { status: 'matched', matchedAt: new Date(), matchedByUserId: session.userId },
      })
      return { statement_line_id: statementLineId, entry_id: entryId, status: 'matched' }
    })
  },

  /**
   * Undo the latest statement import for this bank account (a wrong file): its lines are removed, any match to a
   * voucher is released first. Vouchers themselves are never touched. Calling it again undoes the import before.
   */
  async undoLastImport(session: Session, companyId: string, bankLedgerId: string) {
    await BookkeepingCompanyService.requireOwned(session, companyId)
    await bankLedgerOf(companyId, bankLedgerId)
    return prisma.$transaction(async (tx) => {
      const last = await tx.bookkeepingBankStatementLine.findFirst({
        where: { tallyCompanyId: companyId, bankLedgerId, ...alive },
        orderBy: { createdAt: 'desc' }, select: { importBatch: true },
      })
      if (!last) throw ApiError.notFound('No imported statement lines to undo.')
      const lines = await tx.bookkeepingBankStatementLine.findMany({
        where: { tallyCompanyId: companyId, bankLedgerId, importBatch: last.importBatch, ...alive },
        select: { id: true, status: true },
      })
      const ids = lines.map((l) => l.id)
      await tx.bookkeepingVoucherEntry.updateMany({
        where: { bankStatementLineId: { in: ids } },
        data: { bankStatementLineId: null, reconciledAt: null, reconciledByUserId: null },
      })
      await tx.bookkeepingBankStatementLine.updateMany({ where: { id: { in: ids } }, data: { deletedAt: new Date() } })
      return { removed: ids.length, unmatched: lines.filter((l) => l.status === 'matched').length, import_batch: last.importBatch }
    })
  },

  async unmatch(session: Session, companyId: string, statementLineId: string) {
    await BookkeepingCompanyService.requireOwned(session, companyId)
    return prisma.$transaction(async (tx) => {
      const line = await tx.bookkeepingBankStatementLine.findFirst({ where: { id: statementLineId, tallyCompanyId: companyId, ...alive }, include: { entry: true } })
      if (!line) throw ApiError.notFound('No such statement line.')
      if (line.entry) {
        await tx.bookkeepingVoucherEntry.update({
          where: { id: line.entry.id },
          data: { bankStatementLineId: null, reconciledAt: null, reconciledByUserId: null },
        })
      }
      await tx.bookkeepingBankStatementLine.update({ where: { id: statementLineId }, data: { status: 'unmatched', matchedAt: null, matchedByUserId: null } })
      return { statement_line_id: statementLineId, status: 'unmatched' }
    })
  },

  /** The reconciliation statement: book balance → statement balance. */
  async reconciliation(session: Session, companyId: string, bankLedgerId: string, statementDate: string) {
    await BookkeepingCompanyService.requireOwned(session, companyId)
    const book = await BookkeepingBankingService.bankBook(session, companyId, bankLedgerId, { to: statementDate })
    const lines = await prisma.bookkeepingBankStatementLine.findMany({
      where: { tallyCompanyId: companyId, bankLedgerId, ...alive, date: { lte: statementDate } },
      select: { id: true, status: true, debitPaise: true, creditPaise: true, balancePaise: true, date: true, description: true },
      orderBy: { date: 'asc' },
    }).then((rs) => rs.map(statementLineNums))
    const statementBalance = statementBalanceAt(lines)
    // As at the statement date: a book entry the bank cleared only after it is still in transit, and a statement line
    // matched to a book entry dated after it is not yet in the books.
    const unmatchedBook = book.rows.filter((r) => !r.reconciled || (r.bank_date != null && r.bank_date > statementDate))
    const inBooksByThen = new Set(book.rows.map((r) => r.statement_line_id).filter(Boolean))
    const unmatchedStatement = lines.filter((l) => l.status === 'unmatched' || !inBooksByThen.has(l.id))
    return {
      ledger: book.ledger,
      statement_date: statementDate,
      book_balance_paise: book.closing_paise,
      statement_balance_paise: statementBalance,
      // No running balance on the statement: its balance is not known, so no difference is invented.
      difference_paise: statementBalance == null ? null : book.closing_paise - statementBalance,
      // Bank reconciliation statement: book balance + items the bank has not seen yet ± items the books lack.
      brs: (() => {
        const depositsInTransit = unmatchedBook.reduce((n, r) => n + r.deposit_paise, 0)
        const outstandingPayments = unmatchedBook.reduce((n, r) => n + r.withdrawal_paise, 0)
        const bankDebitsNotInBooks = unmatchedStatement.reduce((n, l) => n + l.debitPaise, 0) // charges, EMI, …
        const bankCreditsNotInBooks = unmatchedStatement.reduce((n, l) => n + l.creditPaise, 0) // interest, receipts, …
        const expected = book.closing_paise - depositsInTransit + outstandingPayments - bankDebitsNotInBooks + bankCreditsNotInBooks
        return {
          book_balance_paise: book.closing_paise,
          less_deposits_in_transit_paise: depositsInTransit,
          add_outstanding_payments_paise: outstandingPayments,
          less_bank_debits_not_in_books_paise: bankDebitsNotInBooks,
          add_bank_credits_not_in_books_paise: bankCreditsNotInBooks,
          expected_statement_balance_paise: expected,
          statement_balance_paise: statementBalance,
          unexplained_difference_paise: statementBalance == null ? null : statementBalance - expected,
        }
      })(),
      missing: statementBalance == null ? 'The statement has no running balance up to this date: upload one with a Balance column, or enter the closing balance printed on it.' : null,
      matched_count: lines.filter((l) => l.status === 'matched').length,
      unmatched_statement_count: unmatchedStatement.length,
      unmatched_book_count: unmatchedBook.length,
      unmatched_book: unmatchedBook,
      unmatched_statement: unmatchedStatement.map((l) => ({
        id: l.id, date: l.date, description: l.description, debit_paise: l.debitPaise, credit_paise: l.creditPaise,
      })),
    }
  },

  /** Freeze a reconciliation as evidence. */
  async saveReconciliation(session: Session, companyId: string, bankLedgerId: string, statementDate: string, notes?: string | null) {
    const r = await BookkeepingBankingService.reconciliation(session, companyId, bankLedgerId, statementDate)
    if (r.statement_balance_paise == null || r.difference_paise == null) throw ApiError.unprocessable('statement_balance_missing', r.missing ?? 'The statement balance is not known.')
    const row = await prisma.bookkeepingBankReconciliation.create({
      data: {
        tallyCompanyId: companyId, bankLedgerId, statementDate,
        bookBalancePaise: r.book_balance_paise,
        statementBalancePaise: r.statement_balance_paise,
        differencePaise: r.difference_paise,
        matchedCount: r.matched_count,
        unmatchedCount: r.unmatched_statement_count + r.unmatched_book_count,
        notes: notes ?? null,
        reconciledByUserId: session.userId,
      },
    })
    return { id: row.id, statement_date: row.statementDate, difference_paise: toNum(row.differencePaise), created_at: row.createdAt.toISOString() }
  },

  async listReconciliations(session: Session, companyId: string, bankLedgerId?: string) {
    await BookkeepingCompanyService.requireOwned(session, companyId)
    const rows = await prisma.bookkeepingBankReconciliation.findMany({
      where: { tallyCompanyId: companyId, ...(bankLedgerId ? { bankLedgerId } : {}) },
      include: { bankLedger: { select: { name: true } } },
      orderBy: { createdAt: 'desc' }, take: 100,
    })
    return rows.map((r) => ({
      id: r.id, bank_ledger_id: r.bankLedgerId, bank_ledger_name: r.bankLedger.name,
      statement_date: r.statementDate, book_balance_paise: toNum(r.bookBalancePaise),
      statement_balance_paise: toNum(r.statementBalancePaise), difference_paise: toNum(r.differencePaise),
      matched_count: r.matchedCount, unmatched_count: r.unmatchedCount,
      notes: r.notes, created_at: r.createdAt.toISOString(),
    }))
  },
}

/**
 * The statement's balance at the end of its last day. Lines of one day may come back in any order, so the day-end
 * is found from the figures: the line whose balance minus its own movement opens the day, plus the whole day's
 * movement, is the balance of the day's last line. null when the lines carry no balance.
 */
export function statementBalanceAt(lines: { date: string; debitPaise: number; creditPaise: number; balancePaise: number | null }[]): number | null {
  const withBal = lines.filter((l) => l.balancePaise != null)
  if (!withBal.length) return null
  const lastDate = withBal.reduce((d, l) => (l.date > d ? l.date : d), withBal[0]!.date)
  const day = lines.filter((l) => l.date === lastDate)
  if (day.some((l) => l.balancePaise == null)) return withBal.filter((l) => l.date === lastDate).at(-1)!.balancePaise
  const move = (l: { debitPaise: number; creditPaise: number }) => l.creditPaise - l.debitPaise
  const dayMove = day.reduce((n, l) => n + move(l), 0)
  const balances = new Set(day.map((l) => l.balancePaise!))
  for (const l of day) {
    const end = l.balancePaise! - move(l) + dayMove
    if (balances.has(end)) return end
  }
  return day.at(-1)!.balancePaise
}
