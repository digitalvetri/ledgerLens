import { prisma, alive } from '../lib/prisma'
import { ApiError } from '../lib/http'
import type { Session } from '../lib/auth'
import { BookkeepingCompanyService } from './BookkeepingCompanyService'
import {
  ledgerBalances, trialBalance, profitAndLoss, balanceSheet, groupSummary,
  type PeriodFilter,
} from '../engine/balances'
import { ageingBucketFor, daysBetween, AGEING_BUCKETS } from '../engine/primitives'
import { entryNums, voucherNums } from '../engine/paise'
import { numify, toNum } from '../lib/money'

/**
 * BookkeepingReportService — every accounting, outstanding and financial report.
 *
 * Each one is a query over posted vouchers (status 'active') and ledger
 * opening balances. Nothing here stores a total, and every row carries the
 * voucher id that produced it so the UI can drill from a statement down to
 * the voucher without a second lookup table.
 */

const ACTIVE = { status: 'active', ...alive }

export interface DayBookRow {
  voucher_id: string
  date: string
  voucher_type_code: string
  voucher_type_name: string
  voucher_number: string
  party_name: string | null
  narration: string | null
  debit_paise: number
  credit_paise: number
  status: string
  ledgers: string[]
}

export const BookkeepingReportService = {
  /** Day Book — every voucher in a date range, newest first. */
  async dayBook(session: Session, companyId: string, filter: { from?: string; to?: string; typeCodes?: string[]; limit?: number; offset?: number; includeCancelled?: boolean } = {}) {
    await BookkeepingCompanyService.requireOwned(session, companyId)
    const scope = {
      tallyCompanyId: companyId, ...alive,
      ...(filter.typeCodes?.length ? { voucherTypeCode: { in: filter.typeCodes } } : {}),
      ...(filter.from || filter.to
        ? { date: { ...(filter.from ? { gte: filter.from } : {}), ...(filter.to ? { lte: filter.to } : {}) } }
        : {}),
    }
    // Totals come from every active voucher of the period, never from the page being shown; a cancelled one is listed
    // (when asked for) but moved no money, so it is never added.
    const [active, cancelled] = await Promise.all([
      prisma.bookkeepingVoucher.aggregate({ where: { ...scope, status: 'active' }, _sum: { totalDebitPaise: true, totalCreditPaise: true }, _count: true }),
      prisma.bookkeepingVoucher.count({ where: { ...scope, status: { not: 'active' } } }),
    ])
    const activeCount = toNum(active._count)
    const rows = await prisma.bookkeepingVoucher.findMany({
      where: filter.includeCancelled ? scope : { ...scope, status: 'active' },
      select: {
        id: true, date: true, voucherTypeCode: true, voucherNumber: true, narration: true, status: true,
        totalDebitPaise: true, totalCreditPaise: true, grandTotalPaise: true,
        partyLedger: { select: { name: true } },
        voucherType: { select: { name: true } },
        entries: { select: { ledger: { select: { name: true } } } },
      },
      orderBy: [{ date: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }], // id: a fixed order, so pages never overlap
      skip: filter.offset ?? 0,
      take: Math.min(filter.limit ?? 200, 1000),
    })
    const items: DayBookRow[] = rows.map((v) => ({
      voucher_id: v.id,
      date: v.date,
      voucher_type_code: v.voucherTypeCode,
      voucher_type_name: v.voucherType.name,
      voucher_number: v.voucherNumber,
      party_name: v.partyLedger?.name ?? null,
      narration: v.narration,
      debit_paise: toNum(v.totalDebitPaise),
      credit_paise: toNum(v.totalCreditPaise),
      status: v.status,
      ledgers: v.entries.map((e) => e.ledger.name),
    }))
    return {
      items,
      totals: {
        debit_paise: toNum(active._sum.totalDebitPaise ?? 0),
        credit_paise: toNum(active._sum.totalCreditPaise ?? 0),
        count: activeCount,
        cancelled_count: cancelled,
        /** Every voucher the list has, over all pages. */
        listed: activeCount + (filter.includeCancelled ? cancelled : 0),
      },
    }
  },

  /**
   * Ledger statement — opening, every movement, running balance, closing.
   * This is the bottom of every drill-down path except the voucher itself.
   */
  async ledgerStatement(session: Session, companyId: string, ledgerId: string, filter: PeriodFilter = {}) {
    await BookkeepingCompanyService.requireOwned(session, companyId)
    const ledger = await prisma.bookkeepingLedger.findFirst({
      where: { id: ledgerId, tallyCompanyId: companyId, ...alive },
      select: { id: true, name: true, group: { select: { id: true, name: true, nature: true } } },
    })
    if (!ledger) throw ApiError.notFound('No such ledger.')

    const [balance] = await ledgerBalances(companyId, { ...filter, ledgerIds: [ledgerId] })
    const entries = await prisma.bookkeepingVoucherEntry.findMany({
      where: {
        tallyCompanyId: companyId, ledgerId,
        voucher: {
          ...ACTIVE,
          ...(filter.from || filter.to
            ? { date: { ...(filter.from ? { gte: filter.from } : {}), ...(filter.to ? { lte: filter.to } : {}) } }
            : {}),
        },
      },
      select: {
        id: true, entryType: true, amountPaise: true, narration: true,
        voucher: {
          select: {
            id: true, date: true, voucherNumber: true, voucherTypeCode: true, narration: true,
            partyLedger: { select: { name: true } },
            entries: { select: { ledgerId: true, entryType: true, ledger: { select: { name: true } } } },
          },
        },
      },
      orderBy: [{ voucher: { date: 'asc' } }, { position: 'asc' }],
    }).then((rs) => rs.map(entryNums))

    let running = balance.openingPaise
    const rows = entries.map((e) => {
      const signed = e.entryType === 'dr' ? e.amountPaise : -e.amountPaise
      running += signed
      // "Particulars" in a Tally-style ledger is the OTHER side of the entry.
      const contra = e.voucher.entries.filter((x) => x.ledgerId !== ledgerId).map((x) => x.ledger.name)
      return {
        voucher_id: e.voucher.id,
        date: e.voucher.date,
        voucher_number: e.voucher.voucherNumber,
        voucher_type_code: e.voucher.voucherTypeCode,
        particulars: contra.length === 1 ? contra[0] : contra.length ? `${contra[0]} + ${contra.length - 1} more` : '—',
        narration: e.narration ?? e.voucher.narration,
        debit_paise: e.entryType === 'dr' ? e.amountPaise : 0,
        credit_paise: e.entryType === 'cr' ? e.amountPaise : 0,
        running_balance_paise: running,
      }
    })

    return {
      ledger: { id: ledger.id, name: ledger.name, group_id: ledger.group.id, group_name: ledger.group.name },
      openingPaise: balance.openingPaise,
      closingPaise: balance.closingPaise,
      debitPaise: balance.debitPaise,
      creditPaise: balance.creditPaise,
      rows,
    }
  },

  /** Cash Book / Bank Book — the ledger statement for cash or bank ledgers. */
  async cashOrBankBook(session: Session, companyId: string, kind: 'cash' | 'bank', filter: PeriodFilter = {}) {
    await BookkeepingCompanyService.requireOwned(session, companyId)
    const groupName = kind === 'cash' ? 'Cash-in-Hand' : 'Bank Accounts'
    const rows = (await ledgerBalances(companyId, filter)).filter((r) => r.primaryGroupName === groupName)
    return {
      kind,
      ledgers: rows.map((r) => ({
        ledger_id: r.ledgerId, ledger_name: r.ledgerName,
        opening_paise: r.openingPaise, debit_paise: r.debitPaise,
        credit_paise: r.creditPaise, closing_paise: r.closingPaise,
      })),
      totals: {
        opening_paise: rows.reduce((s, r) => s + r.openingPaise, 0),
        debit_paise: rows.reduce((s, r) => s + r.debitPaise, 0),
        credit_paise: rows.reduce((s, r) => s + r.creditPaise, 0),
        closing_paise: rows.reduce((s, r) => s + r.closingPaise, 0),
      },
    }
  },

  /** Sales / Purchase / Payment / Receipt / Journal / Contra register. */
  async register(session: Session, companyId: string, typeCode: string, filter: { from?: string | null; to?: string | null } = {}) {
    await BookkeepingCompanyService.requireOwned(session, companyId)
    const rows = await prisma.bookkeepingVoucher.findMany({
      where: {
        tallyCompanyId: companyId, ...ACTIVE, voucherTypeCode: typeCode,
        ...(filter.from || filter.to
          ? { date: { ...(filter.from ? { gte: filter.from } : {}), ...(filter.to ? { lte: filter.to } : {}) } }
          : {}),
      },
      select: {
        id: true, date: true, voucherNumber: true, referenceNumber: true, narration: true,
        taxableValuePaise: true, cgstPaise: true, sgstPaise: true, igstPaise: true, cessPaise: true,
        grandTotalPaise: true, totalDebitPaise: true,
        partyLedger: { select: { id: true, name: true, gstin: true } },
      },
      orderBy: [{ date: 'asc' }, { voucherNumber: 'asc' }],
    }).then((rs) => rs.map(voucherNums))
    const items = rows.map((v) => ({
      voucher_id: v.id,
      date: v.date,
      voucher_number: v.voucherNumber,
      reference_number: v.referenceNumber,
      party_id: v.partyLedger?.id ?? null,
      party_name: v.partyLedger?.name ?? null,
      party_gstin: v.partyLedger?.gstin ?? null,
      narration: v.narration,
      taxable_value_paise: v.taxableValuePaise,
      cgst_paise: v.cgstPaise,
      sgst_paise: v.sgstPaise,
      igst_paise: v.igstPaise,
      cess_paise: v.cessPaise,
      grand_total_paise: v.grandTotalPaise || v.totalDebitPaise,
    }))
    return {
      type_code: typeCode,
      items,
      totals: {
        count: items.length,
        taxableValuePaise: items.reduce((s, r) => s + r.taxable_value_paise, 0),
        cgstPaise: items.reduce((s, r) => s + r.cgst_paise, 0),
        sgstPaise: items.reduce((s, r) => s + r.sgst_paise, 0),
        igstPaise: items.reduce((s, r) => s + r.igst_paise, 0),
        grandTotalPaise: items.reduce((s, r) => s + r.grand_total_paise, 0),
      },
    }
  },

  /**
   * Outstanding receivables / payables with ageing.
   *
   * Bill-wise where the vouchers carry bill allocations; the party's own
   * ledger balance is the control total, and any difference between the
   * two is reported as "on account" rather than quietly dropped.
   */
  async outstandings(session: Session, companyId: string, opts: { side: 'receivable' | 'payable'; asOf?: string | null; ledgerId?: string }) {
    await BookkeepingCompanyService.requireOwned(session, companyId)
    const asOf = opts.asOf ?? new Date().toISOString().slice(0, 10)
    const primaryGroup = opts.side === 'receivable' ? 'Sundry Debtors' : 'Sundry Creditors'
    const sign = opts.side === 'receivable' ? 1 : -1

    const balances = (await ledgerBalances(companyId, { to: asOf }))
      .filter((b) => b.primaryGroupName === primaryGroup)
      .filter((b) => (opts.ledgerId ? b.ledgerId === opts.ledgerId : true))
      .filter((b) => b.closingPaise !== 0)

    const allocations = await prisma.bookkeepingBillAllocation.findMany({
      where: {
        tallyCompanyId: companyId,
        ledgerId: { in: balances.map((b) => b.ledgerId) },
        date: { lte: asOf },
        voucher: ACTIVE,
      },
      select: { ledgerId: true, billRef: true, method: true, amountPaise: true, dueDate: true, date: true, voucherId: true },
    }).then((rs) => rs.map((a) => numify(a, 'amountPaise')))

    // Bills pending when the books began (bill-wise openings): billed on the opening day, settled like any bill. One
    // on the other side (an advance owed back / paid) is an advance.
    const openingBills = await prisma.bookkeepingOpeningBill.findMany({
      where: { tallyCompanyId: companyId, ledgerId: { in: balances.map((b) => b.ledgerId) } },
      select: { ledgerId: true, billRef: true, billDate: true, dueDate: true, asOf: true, amountPaise: true, type: true },
    }).then((rs) => rs.map((a) => numify(a, 'amountPaise')))
    const usualSide = opts.side === 'receivable' ? 'dr' : 'cr'
    for (const o of openingBills) {
      allocations.unshift({ ledgerId: o.ledgerId, billRef: o.billRef, method: o.type === usualSide ? 'new' : 'advance', amountPaise: o.amountPaise, dueDate: o.dueDate, date: o.billDate ?? o.asOf, voucherId: '' })
    }
    const byLedger = new Map<string, typeof allocations>()
    for (const a of allocations) {
      if (!byLedger.has(a.ledgerId)) byLedger.set(a.ledgerId, [])
      byLedger.get(a.ledgerId)!.push(a)
    }

    const parties = balances.map((b) => {
      const rows = byLedger.get(b.ledgerId) ?? []
      const bills = new Map<string, { bill_ref: string; date: string; due_date: string | null; voucher_id: string; amount_paise: number; settled_paise: number }>()
      const advances: typeof rows = []
      // An advance is later adjusted by an 'against' on its own reference: that lowers the advance, it is not a bill.
      const advanceRefs = new Set(rows.filter((a) => a.method === 'advance').map((a) => a.billRef))
      const billRefs = new Set(rows.filter((a) => a.method === 'new').map((a) => a.billRef))
      const adjusted = new Map<string, number>()
      for (const a of rows) {
        if (a.method === 'against' && advanceRefs.has(a.billRef) && !billRefs.has(a.billRef)) {
          adjusted.set(a.billRef, (adjusted.get(a.billRef) ?? 0) + a.amountPaise)
          continue
        }
        if (!bills.has(a.billRef) && a.method !== 'advance' && a.method !== 'on_account') {
          bills.set(a.billRef, { bill_ref: a.billRef, date: a.date, due_date: a.dueDate, voucher_id: a.voucherId, amount_paise: 0, settled_paise: 0 })
        }
        if (a.method === 'advance') { advances.push(a); continue }
        if (a.method === 'on_account') continue // stays in on_account_paise
        const bill = bills.get(a.billRef)!
        if (a.method === 'new') { bill.amount_paise += a.amountPaise; bill.date = a.date; bill.due_date = a.dueDate ?? bill.due_date; bill.voucher_id = a.voucherId }
        else bill.settled_paise += a.amountPaise
      }
      const openBills = Array.from(bills.values())
        .map((bill) => {
          const pending = bill.amount_paise - bill.settled_paise
          const overdueBy = bill.due_date ? daysBetween(bill.due_date, asOf) : daysBetween(bill.date, asOf)
          return {
            ...bill,
            pending_paise: pending,
            days_overdue: bill.due_date ? Math.max(overdueBy, 0) : overdueBy,
            ageing_bucket: ageingBucketFor(bill.due_date ? overdueBy : overdueBy),
          }
        })
        .filter((b2) => b2.pending_paise !== 0)
      const billTotal = openBills.reduce((s, x) => s + x.pending_paise, 0)
      const partyTotal = sign * b.closingPaise
      return {
        ledger_id: b.ledgerId,
        ledger_name: b.ledgerName,
        total_paise: partyTotal,
        bill_total_paise: billTotal,
        on_account_paise: partyTotal - billTotal,
        ...(() => {
          // What is left of each advance after the adjustments made against it (oldest advance first).
          const left = advances.map((x) => ({ bill_ref: x.billRef, date: x.date, amount_paise: x.amountPaise, voucher_id: x.voucherId }))
          for (const [ref, used] of adjusted) {
            let rest = used
            for (const x of left.filter((y) => y.bill_ref === ref).sort((p, q) => p.date.localeCompare(q.date))) {
              const take = Math.min(rest, x.amount_paise)
              x.amount_paise -= take
              rest -= take
            }
          }
          const open = left.filter((x) => x.amount_paise > 0)
          return { advance_paise: open.reduce((n, x) => n + x.amount_paise, 0), advances: open }
        })(),
        bills: openBills,
      }
    })

    const buckets: Record<string, number> = {}
    for (const b of AGEING_BUCKETS) buckets[b.key] = 0
    for (const p of parties) {
      for (const bill of p.bills) buckets[bill.ageing_bucket] += bill.pending_paise
      if (p.on_account_paise !== 0) buckets['not_due'] += p.on_account_paise
    }

    return {
      side: opts.side,
      as_of: asOf,
      parties: parties.sort((a, b) => b.total_paise - a.total_paise),
      totalPaise: parties.reduce((s, p) => s + p.total_paise, 0),
      ageing: AGEING_BUCKETS.map((b) => ({ key: b.key, label: b.label, amount_paise: buckets[b.key] })),
    }
  },

  async trialBalance(session: Session, companyId: string, filter: PeriodFilter = {}) {
    await BookkeepingCompanyService.requireOwned(session, companyId)
    return trialBalance(companyId, filter)
  },

  async profitAndLoss(session: Session, companyId: string, filter: PeriodFilter = {}) {
    await BookkeepingCompanyService.requireOwned(session, companyId)
    return profitAndLoss(companyId, filter)
  },

  async balanceSheet(session: Session, companyId: string, opts: { asOf?: string | null; fyStart?: string | null } = {}) {
    await BookkeepingCompanyService.requireOwned(session, companyId)
    return balanceSheet(companyId, opts)
  },

  async groupSummary(session: Session, companyId: string, filter: PeriodFilter = {}) {
    await BookkeepingCompanyService.requireOwned(session, companyId)
    return groupSummary(companyId, filter)
  },

  /**
   * Cash flow, indirect-lite: the actual movement through cash and bank
   * ledgers, classified by the primary group on the other side of each
   * entry. It reconciles to the change in cash + bank by construction.
   */
  async cashFlow(session: Session, companyId: string, filter: { from?: string | null; to?: string | null } = {}) {
    await BookkeepingCompanyService.requireOwned(session, companyId)
    const balances = await ledgerBalances(companyId, filter)
    const cashBank = balances.filter((b) => b.primaryGroupName === 'Cash-in-Hand' || b.primaryGroupName === 'Bank Accounts')
    const cashBankIds = new Set(cashBank.map((b) => b.ledgerId))

    const entries = await prisma.bookkeepingVoucherEntry.findMany({
      where: {
        tallyCompanyId: companyId,
        ledgerId: { in: Array.from(cashBankIds) },
        voucher: {
          ...ACTIVE,
          ...(filter.from || filter.to
            ? { date: { ...(filter.from ? { gte: filter.from } : {}), ...(filter.to ? { lte: filter.to } : {}) } }
            : {}),
        },
      },
      select: {
        entryType: true, amountPaise: true,
        voucher: { select: { id: true, entries: { select: { ledgerId: true, entryType: true, amountPaise: true } } } },
      },
    }).then((rs) => rs.map((e) => ({ ...entryNums(e), voucher: { ...e.voucher, entries: e.voucher.entries.map(entryNums) } })))

    const natureOf = new Map(balances.map((b) => [b.ledgerId, b.primaryGroupName]))
    const inflow = new Map<string, number>()
    const outflow = new Map<string, number>()
    const ACTIVITY: Record<string, 'investing' | 'financing'> = {
      'Fixed Assets': 'investing', Investments: 'investing', 'Capital Account': 'financing', 'Loans (Liability)': 'financing',
    }
    const activities = { operating: 0, investing: 0, financing: 0 }
    for (const e of entries) {
      // The cash / bank line is paid for by the lines on the OTHER side (a receipt's discount line is not cash).
      const other = e.entryType === 'dr' ? 'cr' : 'dr'
      const counter = e.voucher.entries.filter((x) => !cashBankIds.has(x.ledgerId) && x.entryType === other)
      const counterTotal = counter.reduce((s, x) => s + x.amountPaise, 0)
      if (!counterTotal) continue // cash ↔ bank transfer: no flow in or out of the business
      // Largest-remainder split: the shares always add up to the cash line exactly.
      const raw = counter.map((c) => (e.amountPaise * c.amountPaise) / counterTotal)
      const shares = raw.map(Math.floor)
      let left = e.amountPaise - shares.reduce((s, x) => s + x, 0)
      raw.map((r, i) => [r - Math.floor(r), i] as const).sort((x, y) => y[0] - x[0]).forEach(([, i]) => { if (left > 0) { shares[i]! += 1; left-- } })
      counter.forEach((c, i) => {
        const label = natureOf.get(c.ledgerId) ?? 'Other'
        const target = e.entryType === 'dr' ? inflow : outflow
        target.set(label, (target.get(label) ?? 0) + shares[i]!)
        activities[ACTIVITY[label] ?? 'operating'] += (e.entryType === 'dr' ? 1 : -1) * shares[i]!
      })
    }
    const opening = cashBank.reduce((s, b) => s + b.openingPaise, 0)
    const closing = cashBank.reduce((s, b) => s + b.closingPaise, 0)
    return {
      opening_paise: opening,
      closing_paise: closing,
      net_change_paise: closing - opening,
      operating_paise: activities.operating,
      investing_paise: activities.investing,
      financing_paise: activities.financing,
      inflows: Array.from(inflow.entries()).map(([label, amount_paise]) => ({ label, amount_paise })).sort((a, b) => b.amount_paise - a.amount_paise),
      outflows: Array.from(outflow.entries()).map(([label, amount_paise]) => ({ label, amount_paise })).sort((a, b) => b.amount_paise - a.amount_paise),
    }
  },

  /**
   * Ratio analysis. Every ratio is null when its denominator is zero —
   * a made-up "0.00" ratio is worse than an honest blank.
   */
  async ratios(session: Session, companyId: string, opts: { asOf?: string | null; fyStart?: string | null } = {}) {
    await BookkeepingCompanyService.requireOwned(session, companyId)
    const [bs, pl, balances] = await Promise.all([
      balanceSheet(companyId, opts),
      profitAndLoss(companyId, { from: opts.fyStart ?? null, to: opts.asOf ?? null }),
      ledgerBalances(companyId, { to: opts.asOf ?? null }),
    ])
    // Each ledger counts on the side its balance is on: a customer in credit (advance received) is a liability, a
    // supplier in debit (advance paid) an asset, an overdrawn bank a liability.
    const CURRENT = ['Current Assets', 'Sundry Debtors', 'Cash-in-Hand', 'Bank Accounts', 'Current Liabilities', 'Sundry Creditors', 'Duties & Taxes']
    const debitOf = (groups: string[]) => balances.filter((b) => groups.includes(b.primaryGroupName)).reduce((s, b) => s + Math.max(b.closingPaise, 0), 0)
    const creditOf = (groups: string[]) => balances.filter((b) => groups.includes(b.primaryGroupName)).reduce((s, b) => s + Math.max(-b.closingPaise, 0), 0)
    // Closing stock is a current asset (so in the current ratio) but not a quick one.
    const currentAssets = debitOf(CURRENT) + pl.closingStockPaise
    const currentLiabilities = creditOf(CURRENT)
    const quickAssets = debitOf(['Sundry Debtors', 'Cash-in-Hand', 'Bank Accounts'])
    const div = (a: number, b: number) => (b === 0 ? null : Math.round((a / b) * 100) / 100)
    return {
      as_of: opts.asOf ?? null,
      working_capital_paise: currentAssets - currentLiabilities,
      current_ratio: div(currentAssets, currentLiabilities),
      quick_ratio: div(quickAssets, currentLiabilities),
      debt_equity_ratio: div(creditOf(['Loans (Liability)']), creditOf(['Capital Account'])),
      gross_profit_pct: pl.income.totalPaise ? Math.round((pl.grossProfitPaise / pl.income.totalPaise) * 10000) / 100 : null,
      net_profit_pct: pl.income.totalPaise ? Math.round((pl.netProfitPaise / pl.income.totalPaise) * 10000) / 100 : null,
      net_profit_paise: pl.netProfitPaise,
      total_assets_paise: bs.assets.totalPaise,
    }
  },
}
