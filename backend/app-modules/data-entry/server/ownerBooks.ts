import 'server-only'
import { and, asc, deCompanies, deFinancialYears, eq, inArray, isNull, sql, type Tx } from '@ledgerlens/db'
import type { BooksSpace } from './lib/auth'
import { runWithDb, prisma } from './lib/prisma'
import { ledgerBalances, profitAndLoss } from './engine/balances'
import { gstSummary } from './engine/gst'
import { renderClientDashboard } from './services/BookkeepingClientReportService'

/**
 * Business-owner login: the numbers and the report come from the Books kept for the business (its one client),
 * read-only. Same Books company and year choice as the client's live link.
 */
const istToday = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10)

export async function ownerBooks(tx: Tx, firmId: string, clientId: string) {
  const [co] = await tx
    .select({ id: deCompanies.id, space: deCompanies.space })
    .from(deCompanies)
    .where(and(eq(deCompanies.firmId, firmId), eq(deCompanies.clientId, clientId), eq(deCompanies.active, true), inArray(deCompanies.space, ['auditos', 'data_entry']), isNull(deCompanies.deletedAt)))
    .orderBy(sql`${deCompanies.space} = 'auditos' desc`, asc(deCompanies.createdAt))
    .limit(1)
  if (!co) return null
  const fys = await tx.select().from(deFinancialYears).where(eq(deFinancialYears.tallyCompanyId, co.id)).orderBy(asc(deFinancialYears.startDate))
  if (!fys.length) return null
  const d = istToday()
  const fy = fys.find((f) => f.startDate <= d && d <= f.endDate) ?? fys[fys.length - 1]!
  return { companyId: co.id, space: co.space as BooksSpace, fy }
}

export interface OwnerSummary {
  ready: boolean
  month: string
  yearLabel: string | null
  moneyInPaise: number
  moneyOutPaise: number
  profitMonthPaise: number
  profitYearPaise: number
  bankPaise: number
  cashPaise: number
  gstPayablePaise: number
  gstCreditPaise: number
  receivablePaise: number
  payablePaise: number
}

const empty = (month: string): OwnerSummary => ({
  ready: false, month, yearLabel: null, moneyInPaise: 0, moneyOutPaise: 0, profitMonthPaise: 0, profitYearPaise: 0,
  bankPaise: 0, cashPaise: 0, gstPayablePaise: 0, gstCreditPaise: 0, receivablePaise: 0, payablePaise: 0,
})

/** Home screen figures: this month's money in / out and profit, today's balances, GST and who owes whom. */
export async function ownerSummary(tx: Tx, firmId: string, userId: string, clientId: string): Promise<OwnerSummary> {
  const today = istToday()
  const monthStart = `${today.slice(0, 7)}-01`
  const b = await ownerBooks(tx, firmId, clientId)
  if (!b) return empty(monthStart)
  return runWithDb({ tx, firmId, userId }, async () => {
    const year = { from: b.fy.startDate, to: today < b.fy.endDate ? today : b.fy.endDate }
    const month = { from: monthStart, to: today }
    const [all, monthRows, plMonth, plYear, gst] = await Promise.all([
      ledgerBalances(b.companyId, { to: today }),
      ledgerBalances(b.companyId, month),
      profitAndLoss(b.companyId, month),
      profitAndLoss(b.companyId, year),
      gstSummary(b.companyId, year),
    ])
    const sum = (rows: typeof all, groups: string[], f: (r: (typeof all)[number]) => number) => rows.filter((r) => groups.includes(r.primaryGroupName) || groups.includes(r.groupName)).reduce((s, r) => s + f(r), 0)
    const money = ['Bank Accounts', 'Cash-in-Hand', 'Bank OD A/c']
    return {
      ready: true,
      month: monthStart,
      yearLabel: b.fy.label ?? null,
      moneyInPaise: sum(monthRows, money, (r) => r.debitPaise),
      moneyOutPaise: sum(monthRows, money, (r) => r.creditPaise),
      profitMonthPaise: plMonth.netProfitPaise,
      profitYearPaise: plYear.netProfitPaise,
      bankPaise: sum(all, ['Bank Accounts', 'Bank OD A/c'], (r) => r.closingPaise),
      cashPaise: sum(all, ['Cash-in-Hand'], (r) => r.closingPaise),
      gstPayablePaise: Math.max(gst.net.totalPaise, 0) + Math.max(gst.reverseCharge.unpaidPaise, 0),
      gstCreditPaise: Math.max(-gst.net.totalPaise, 0),
      receivablePaise: Math.max(sum(all, ['Sundry Debtors'], (r) => r.closingPaise), 0),
      payablePaise: Math.max(sum(all, ['Sundry Creditors'], (r) => -r.closingPaise), 0),
    }
  })
}

/** The full report (P&L, Balance Sheet, GST, bank, bills, downloads): the client dashboard of the business's Books. */
export async function ownerReportHtml(tx: Tx, firmId: string, userId: string, clientId: string, businessName: string): Promise<string | null> {
  const b = await ownerBooks(tx, firmId, clientId)
  if (!b) return null
  return runWithDb({ tx, firmId, userId }, () =>
    renderClientDashboard(prisma, { companyId: b.companyId, financialYearId: b.fy.id, from: b.fy.startDate, to: b.fy.endDate, preparedBy: businessName, firmContact: null }, { easy: true }),
  )
}
