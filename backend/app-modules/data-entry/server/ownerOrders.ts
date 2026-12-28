import 'server-only'
import { z } from 'zod'
import { and, clientDocuments, deOrderConversions, eq } from '@ledgerlens/db'
import { enqueue } from '@ledgerlens/server'
import { HttpError } from '../../shared/server/context'
import type { OwnerContext } from '../../owner/server/owner'
import { stateCodeOf } from '../ui-auditos/lib/gst-states'
import { createCompany, ensureYear, findCompany } from './autoBooks'
import { splitTax, isInterState } from './engine/voucherMath'
import type { Session } from './lib/auth'
import { writeAudit } from './lib/audit'
import { alive, prisma, rawTx } from './lib/prisma'
import { convertOrder, getOrder, listOrders, type OrderListRow, type OrderSource } from './orderConversions'
import { inOwnerBooks } from './ownerVouchers'
import { BookkeepingInventoryService } from './services/BookkeepingInventoryService'
import { BookkeepingLedgerService } from './services/BookkeepingLedgerService'
import { BookkeepingVoucherService } from './services/BookkeepingVoucherService'

/**
 * User login · Orders: purchase orders written by the user (or read from an order they sent), turned into purchase
 * invoices. The same engine as Books → Purchase → Orders (orderConversions.ts): an order never posts and is never
 * changed; each bill made from it is an ordinary Purchase voucher. Suppliers and items are named by typing.
 */
const istToday = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10)
const clean = (s: string) => s.trim().replace(/\s+/g, ' ')
const same = (a: string, b: string) => clean(a).toLowerCase() === clean(b).toLowerCase()
const money = z.number().int().nonnegative().max(1_000_000_000_000)

const lineSchema = z.object({
  description: z.string().trim().min(1, 'Name the item on every line').max(200),
  qtyMilli: z.number().int().positive('Enter a quantity on every line').max(1_000_000_000),
  ratePaise: money,
  gstRateBp: z.number().int().min(0).max(10_000).default(0),
})
export const newOrderSchema = z.object({
  supplier: z.string().trim().min(1, 'Enter the supplier').max(100),
  number: z.string().trim().max(50).optional(),
  date: z.iso.date('Enter the date'),
  note: z.string().trim().max(1000).optional(),
  lines: z.array(lineSchema).min(1, 'Add at least one item').max(200),
})
export const convertSchema = z.object({
  /** one per open form: a double click makes one bill */
  key: z.string().min(8).max(100),
  supplier: z.string().trim().min(1, 'Enter the supplier').max(100),
  billNo: z.string().trim().min(1, "Enter the supplier's bill number").max(100),
  billDate: z.iso.date('Enter the bill date'),
  /** only used while the two states are not known: is the supplier in another state (IGST)? */
  otherState: z.boolean().nullable().optional(),
  reason: z.string().trim().max(500).nullable().optional(),
  lines: z.array(lineSchema.extend({ orderLine: z.number().int().nonnegative().nullable(), hsn: z.string().max(20).default(''), unit: z.string().max(20).default(''), discountPaise: money.default(0) })).min(1, 'Add at least one item').max(200),
  charges: z.array(z.object({ label: z.string().trim().min(1, 'Name every charge').max(100), amountPaise: money.positive('Enter an amount for every charge'), gstRateBp: z.number().int().min(0).max(10_000).default(0) })).max(20).default([]),
})

/** The first thing a new user does may be an order: their Books are started, and the year of `date` is open. */
async function booksFor(o: OwnerContext, date: string) {
  let co = await findCompany(o.firmId, o.clientId)
  if (!co) {
    await createCompany(o.firmId, o.clientId, o.clientName, date < istToday() ? date : istToday())
    co = await findCompany(o.firmId, o.clientId)
  }
  if (co) await ensureYear(o.firmId, co, date, await inOwnerBooks(o, [], (_s, id) => prisma.bookkeepingFinancialYear.findMany({ where: { tallyCompanyId: id }, select: { startDate: true, endDate: true } })))
}

/** The account with this name, or a new one in the group. One of another kind (a bank, an expense) is not used silently. */
async function ledgerNamed(s: Session, companyId: string, typed: string, group: string, allowed: RegExp, what: string): Promise<string> {
  const name = clean(typed)
  const all: { id: string; name: string; active: boolean; group?: { name: string } | null }[] = await prisma.bookkeepingLedger.findMany({ where: { tallyCompanyId: companyId, ...alive }, select: { id: true, name: true, active: true, group: { select: { name: true } } } })
  const have = all.find((l) => same(l.name, name))
  if (have) {
    if (!have.active || !allowed.test(have.group?.name ?? '')) throw new HttpError(400, `"${have.name}" is already another account in your books. Type another name for the ${what}.`)
    return have.id
  }
  const g = await prisma.bookkeepingGroup.findFirst({ where: { tallyCompanyId: companyId, name: group, ...alive }, select: { id: true } })
  if (!g) throw new HttpError(422, `Your books have no "${group}" group.`)
  const l = await BookkeepingLedgerService.create(s, companyId, { name, groupId: g.id })
  await writeAudit({ actorUserId: s.userId, action: 'tally.ledger_created', entityType: 'TallyLedger', entityId: l.id, after: { company_id: companyId, name: l.name, group_id: l.group_id, owner: true } })
  return l.id
}
const supplierLedger = (s: Session, companyId: string, name: string) => ledgerNamed(s, companyId, name, 'Sundry Creditors', /^sundry (creditors|debtors)$/i, 'supplier')

/** The account purchases go to: "Purchases" when there is one, else the first of its group, else it is made. */
async function purchasesLedger(s: Session, companyId: string): Promise<string> {
  const all: { id: string; name: string }[] = await prisma.bookkeepingLedger.findMany({ where: { tallyCompanyId: companyId, active: true, group: { name: 'Purchase Accounts' }, ...alive }, select: { id: true, name: true }, orderBy: { name: 'asc' } })
  return (all.find((l) => /^purchases?$/i.test(l.name)) ?? all[0])?.id ?? ledgerNamed(s, companyId, 'Purchases', 'Purchase Accounts', /^purchase accounts$/i, 'purchases')
}

/** Another state (IGST), the same one (CGST + SGST), or null while either side's state is not known. */
async function interStateWith(companyId: string, partyLedgerId: string | null): Promise<boolean | null> {
  const co = await prisma.bookkeepingCompany.findFirst({ where: { id: companyId }, select: { gstin: true, state: true } })
  const p = partyLedgerId ? await prisma.bookkeepingLedger.findFirst({ where: { id: partyLedgerId, tallyCompanyId: companyId }, select: { gstin: true, state: true } }) : null
  return isInterState({ flow: 'inward', companyState: stateCodeOf(co) || null, partyState: stateCodeOf(p) || null })
}

export function listOwnerOrders(o: OwnerContext): Promise<{ items: OrderListRow[]; suppliers: string[]; products: string[] }> {
  return inOwnerBooks<{ items: OrderListRow[]; suppliers: string[]; products: string[] }>(o, { items: [], suppliers: [], products: [] }, async (s, companyId) => {
    const suppliers: { name: string }[] = await prisma.bookkeepingLedger.findMany({ where: { tallyCompanyId: companyId, active: true, group: { name: 'Sundry Creditors' }, ...alive }, select: { name: true }, orderBy: { name: 'asc' } })
    const products: { name: string }[] = await prisma.bookkeepingStockItem.findMany({ where: { tallyCompanyId: companyId, ...alive }, select: { name: true }, orderBy: { name: 'asc' } })
    return { items: await listOrders(s, companyId, 'purchase'), suppliers: suppliers.map((x) => x.name), products: products.map((x) => x.name) }
  })
}

export async function createOwnerOrder(o: OwnerContext, input: unknown): Promise<{ id: string; number: string }> {
  const b = newOrderSchema.parse(input)
  await booksFor(o, b.date)
  return inOwnerBooks(o, null, async (s, companyId) => {
    const party = await supplierLedger(s, companyId, b.supplier)
    const inter = (await interStateWith(companyId, party)) ?? false
    const stock: { id: string; name: string }[] = await prisma.bookkeepingStockItem.findMany({ where: { tallyCompanyId: companyId, ...alive }, select: { id: true, name: true } })
    const units = await BookkeepingInventoryService.listUnits(s, companyId)
    const items: { stockItemId: string; direction: 'in'; qtyMilli: number; ratePaise: number; amountPaise: number; gstRateBp: number; cgstPaise: number; sgstPaise: number; igstPaise: number; description: string }[] = []
    for (const l of b.lines) {
      let item = stock.find((x) => same(x.name, l.description))
      if (!item) {
        item = await BookkeepingInventoryService.createItem(s, companyId, { name: clean(l.description), unitId: units.find((u) => u.name === 'Nos')?.id ?? null, gstRateBp: l.gstRateBp })
        stock.push(item)
      }
      const amount = Math.round((l.ratePaise * l.qtyMilli) / 1000)
      const t = splitTax(amount, l.gstRateBp, inter)
      items.push({ stockItemId: item.id, direction: 'in' as const, qtyMilli: l.qtyMilli, ratePaise: l.ratePaise, amountPaise: amount, gstRateBp: l.gstRateBp, cgstPaise: t.cgst_paise, sgstPaise: t.sgst_paise, igstPaise: t.igst_paise, description: clean(l.description) })
    }
    const v = await BookkeepingVoucherService.create(s, companyId, { voucherTypeCode: 'purchase_order', date: b.date, voucherNumber: b.number || undefined, narration: b.note || null, partyLedgerId: party, items })
    await writeAudit({ actorUserId: s.userId, action: 'tally.voucher_created', entityType: 'TallyVoucher', entityId: v.id, after: { company_id: companyId, voucher_number: v.voucher_number, type: 'purchase_order', total_paise: v.grand_total_paise, owner: true } })
    return { id: v.id, number: v.voucher_number }
  })
}

const purchaseOnly = (kind: string) => { if (kind !== 'purchase') throw new HttpError(404, 'No such purchase order.') }

/** One order: what was ordered, what is left, the bills made from it. */
export function getOwnerOrder(o: OwnerContext, source: OrderSource, id: string) {
  return inOwnerBooks(o, null, async (s, companyId) => {
    const d = await getOrder(s, companyId, source, id)
    purchaseOnly(d.order.kind)
    return { ...d, interState: await interStateWith(companyId, d.order.partyLedgerId) }
  })
}
export type OwnerOrder = Awaited<ReturnType<typeof getOwnerOrder>>

/** Makes the purchase invoice the user confirmed. The order stays as it is. */
export async function convertOwnerOrder(o: OwnerContext, source: OrderSource, id: string, input: unknown) {
  const b = convertSchema.parse(input)
  await booksFor(o, b.billDate)
  return inOwnerBooks(o, null, async (s, companyId) => {
    const { order } = await getOrder(s, companyId, source, id)
    purchaseOnly(order.kind)
    // The supplier as the order knows it (found by GSTIN or name) unless another name was typed.
    const party = order.partyLedgerId && same(b.supplier, order.party) ? order.partyLedgerId : await supplierLedger(s, companyId, b.supplier)
    const charges: { ledgerId: string; label: string; amountPaise: number; gstRateBp: number }[] = []
    for (const c of b.charges) charges.push({ ...c, ledgerId: await ledgerNamed(s, companyId, c.label, 'Direct Expenses', /expenses/i, 'charge') })
    const out = await convertOrder(s, companyId, source, id, {
      idempotencyKey: b.key, partyLedgerId: party, invoiceNumber: b.billNo, invoiceDate: b.billDate, placeOfSupply: null, tradeLedgerId: await purchasesLedger(s, companyId),
      lines: b.lines.map((l) => ({ ...l, cessPaise: 0 })), charges, roundOffPaise: null, overrideReason: b.reason || null, narration: null, interStateIfUnknown: b.otherState ?? null,
    })
    if (!out.duplicate) {
      await writeAudit({ actorUserId: s.userId, action: 'tally.order_converted', entityType: 'TallyVoucher', entityId: out.voucher.id, after: { company_id: companyId, order_source: source, order_id: id, invoice: out.voucher.voucher_number, total_paise: out.voucher.grand_total_paise, override: b.reason || null, owner: true } })
    }
    return { id: out.voucher.id, number: out.voucher.voucher_number, totalPaise: out.voucher.grand_total_paise }
  })
}

/** Deletes an order typed here. One with bills keeps them safe: those are deleted first. (A sent file is deleted in Send.) */
export function deleteOwnerOrder(o: OwnerContext, id: string): Promise<void> {
  return inOwnerBooks(o, null, async (s, companyId) => {
    const d = await getOrder(s, companyId, 'voucher', id)
    purchaseOnly(d.order.kind)
    if (d.conversions.some((c) => c.invoiceStatus === 'active')) throw new HttpError(409, 'A purchase invoice was made from this order. Delete that invoice in Vouchers first.')
    await rawTx().delete(deOrderConversions).where(and(eq(deOrderConversions.tallyCompanyId, companyId), eq(deOrderConversions.orderSource, 'voucher'), eq(deOrderConversions.orderRefId, id)))
    await BookkeepingVoucherService.cancel(s, companyId, id, 'Deleted by the user')
    await writeAudit({ actorUserId: s.userId, action: 'voucher.delete', entityType: 'TallyVoucher', entityId: id, before: { voucher_number: d.order.number, type: 'purchase_order' }, after: { company_id: companyId, owner: true } })
  })
}

/** An order that was sent as a file and not read yet: read now. */
export async function readOwnerOrder(o: OwnerContext, id: string): Promise<void> {
  const [d] = await o.db((tx) => tx.select({ id: clientDocuments.id }).from(clientDocuments).where(and(eq(clientDocuments.id, id), eq(clientDocuments.firmId, o.firmId), eq(clientDocuments.clientId, o.clientId), eq(clientDocuments.docType, 'purchase_order'))))
  if (!d) throw new HttpError(404, 'No such purchase order.')
  await enqueue('document-sort', { firmId: o.firmId, documentId: id, enter: true }, { jobId: `doc-enter-${id}-${Date.now()}` })
}
