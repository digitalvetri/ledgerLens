import { and, deLedgers, deVoucherEntries, deVouchers, eq, isNull, sql } from '@ledgerlens/db'
import { alive, prisma, rawTx } from '../lib/prisma'

/**
 * GOODS BOUGHT WITH NO QUANTITY. A purchase told by a message or a bill photo has a value but no stock item, so the item
 * engine cannot see it, and the whole of it would count as sold on the day it was bought. Here it is held by VALUE,
 * worked out from the vouchers each time (nothing is stored):
 *
 *   held = goods bought − goods returned − cost known to be used or sold − what later sales can have used up
 *
 * A sale that does not say what its goods cost cannot use up more than it was sold for: that much is taken as sold, and
 * the rest is certainly still there. So goods with no sale after them are all in stock, and a business that sells more
 * than it buys holds none until it says otherwise. A journal Dr a direct expense / Cr Purchases ("raw material
 * consumed", "cost of goods sold") gives the real cost: a cost of sales explains the sales of its own day, or of the
 * whole month when it is dated the last day of one. Vouchers with stock items are left to the item engine.
 */
export interface GoodsDay { date: string; bought: number; sold: number; used: number; costOfSales: number }

const monthEnd = (d: string) => new Date(Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)), 0)).toISOString().slice(0, 10)

/** Value held at the end of each date asked for, and how much of the goods was only taken as sold (its cost not told). */
export function foldGoods(days: GoodsDay[], dates: string[]): { held: number; assumed: number }[] {
  const steps: { date: string; held: number; assumed: number }[] = []
  let held = 0, assumed = 0, sales = 0, month = '', start = { held: 0, assumed: 0, bought: 0, used: 0 }
  for (const d of [...days].sort((a, b) => (a.date < b.date ? -1 : 1))) {
    if (d.date.slice(0, 7) !== month) { month = d.date.slice(0, 7); start = { held, assumed, bought: 0, used: 0 } }
    start.bought += d.bought; start.used += d.used + d.costOfSales
    if (d.costOfSales > 0 && d.date === monthEnd(d.date)) {
      held = Math.max(0, start.held + start.bought - start.used); assumed = start.assumed
    } else {
      held = Math.max(0, held + d.bought - d.used - d.costOfSales)
      const gone = d.costOfSales > 0 ? 0 : Math.min(held, Math.max(0, d.sold))
      held -= gone; assumed += gone
      if (d.costOfSales <= 0 && d.sold > 0) sales += d.sold
      // Goods a customer sent back are in stock again, at the share of the cost their sale had taken.
      if (d.sold < 0 && sales > 0) { const back = Math.round(assumed * Math.min(1, -d.sold / sales)); held += back; assumed -= back; sales = Math.max(0, sales + d.sold) }
    }
    steps.push({ date: d.date, held, assumed })
  }
  return dates.map((at) => {
    let r = { held: 0, assumed: 0 }
    for (const s of steps) { if (s.date > at) break; r = s }
    return { held: r.held, assumed: r.assumed }
  })
}

export async function goodsDays(companyId: string): Promise<GoodsDay[]> {
  const groups = new Map((await prisma.bookkeepingGroup.findMany({ where: { tallyCompanyId: companyId, ...alive }, select: { id: true, name: true, parentGroupId: true } })).map((g) => [g.id, g]))
  const root = (id: string) => { let g = groups.get(id); for (let i = 0; g?.parentGroupId && groups.has(g.parentGroupId) && i < 20; i++) g = groups.get(g.parentGroupId); return g?.name ?? '' }
  const ids = (name: string) => [...groups.keys()].filter((id) => root(id) === name)
  const inAny = (list: string[]) => (list.length ? sql`${deLedgers.groupId} in (${sql.join(list.map((i) => sql`${i}::uuid`), sql`, `)})` : sql`false`)
  // (Work sold uses up no goods.)
  const work = sql`${deLedgers.name} ~* '\\y(services?|consult\\w*|labour|job ?work|repairs?|installation|amc|professional|training)\\y'`
  const buy = inAny(ids('Purchase Accounts')), sell = inAny(ids('Sales Accounts')), direct = inAny(ids('Direct Expenses'))
  const net = sql`case when ${deVoucherEntries.entryType} = 'dr' then ${deVoucherEntries.amountPaise} else -${deVoucherEntries.amountPaise} end`
  const rows = await rawTx().select({
    date: deVouchers.date, type: deVouchers.voucherTypeCode,
    bought: sql<string>`coalesce(sum(${net}) filter (where ${buy}), 0)`,
    sold: sql<string>`coalesce(-sum(${net}) filter (where ${sell} and not ${work}), 0)`,
    direct: sql<string>`coalesce(sum(${net}) filter (where ${direct}), 0)`,
    sales: sql<boolean>`coalesce(bool_or(${direct} and ${deLedgers.name} ~* 'cost of (goods|sales)|cogs'), false)`,
  }).from(deVoucherEntries)
    .innerJoin(deVouchers, eq(deVouchers.id, deVoucherEntries.voucherId))
    .innerJoin(deLedgers, eq(deLedgers.id, deVoucherEntries.ledgerId))
    .where(and(eq(deVouchers.tallyCompanyId, companyId), eq(deVouchers.status, 'active'), isNull(deVouchers.deletedAt),
      sql`(${buy} or ${sell} or ${direct})`, sql`not exists (select 1 from de_voucher_items i where i.voucher_id = ${deVouchers.id})`))
    .groupBy(deVouchers.id, deVouchers.date, deVouchers.voucherTypeCode)
  const days = new Map<string, GoodsDay>()
  for (const r of rows) {
    const d = days.get(r.date) ?? { date: r.date, bought: 0, sold: 0, used: 0, costOfSales: 0 }
    const bought = Number(r.bought), used = r.type === 'journal' && bought < 0 && Number(r.direct) > 0
    if (used) d[r.sales ? 'costOfSales' : 'used'] += -bought
    else d.bought += bought
    d.sold += Number(r.sold)
    days.set(r.date, d)
  }
  return [...days.values()]
}
