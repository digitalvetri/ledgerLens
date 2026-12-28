/**
 * Books → Purchase / Sales → Orders: purchase and sales orders converted into invoices.
 *
 * An order is either a client document sorted as a purchase / sales order (its lines read once and kept on the
 * document) or an order voucher typed in Books. The order itself never posts and is never changed. Converting it
 * opens an editable invoice (prefilled, never assumed billed); only when the person confirms does an ordinary
 * Purchase / Sales voucher post through the Books engine. Each invoice made from an order is a row of
 * de_order_conversions: what it billed against which order line, the comparison the person confirmed, and any
 * override of the order's remaining quantity / value. A cancelled invoice gives its quantity and value back.
 */
import { and, clientDocuments, deCompanies, deOrderConversions, eq, inArray } from '@ledgerlens/db'
import { alive, lockSequence, prisma, rawTx } from './lib/prisma'
import { ApiError } from './lib/http'
import { parseTaxConfig, postVoucher, type EntryInput } from './engine/posting'
import { isInterState } from './engine/voucherMath'
import { stateCodeOf } from '../ui-auditos/lib/gst-states'
import {
  compareWithOrder, computeInvoice, orderBalance, orderLinesFromFacts, num,
  type BilledInvoice, type ChargeDraft, type InvoiceLineDraft, type OrderBalance, type OrderLine,
} from './engine/orderConversion'
import { BookkeepingCompanyService } from './services/BookkeepingCompanyService'
import { BookkeepingVoucherService } from './services/BookkeepingVoucherService'
import type { Session } from './lib/auth'

export type OrderKind = 'purchase' | 'sales'
export type OrderSource = 'document' | 'voucher'
const ORDER_TYPE: Record<OrderKind, 'purchase_order' | 'sales_order'> = { purchase: 'purchase_order', sales: 'sales_order' }

export interface OrderView {
  source: OrderSource
  refId: string
  kind: OrderKind
  number: string
  date: string | null
  party: string
  partyGstin: string
  /** the Books ledger of the party, when one is known (order voucher) or found by name / GSTIN */
  partyLedgerId: string | null
  placeOfSupply: string
  lines: OrderLine[]
  charges: { label: string; amountPaise: number; gstRateBp: number }[]
  totalPaise: number
  /** the order's lines have been read (a document read by AI; an order voucher always) */
  read: boolean
  fileName: string | null
}

export interface ConversionView {
  id: string
  invoiceVoucherId: string
  invoiceNumber: string
  invoiceDate: string
  invoiceStatus: string
  altered: boolean
  taxablePaise: number
  totalPaise: number
  overrideReason: string | null
  createdAt: string
  createdBy: string | null
  lines: { orderLine: number | null; description: string; qtyMilli: number; taxablePaise: number }[]
}

const iso = (s: string | null | undefined) => {
  const t = (s ?? '').trim()
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t)
  if (m) return `${m[1]}-${m[2]}-${m[3]}`
  m = /^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})$/.exec(t)
  if (m) return `${m[3]!.length === 2 ? `20${m[3]}` : m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`
  return null
}
const key = (s: string | null | undefined) => (s ?? '').toLowerCase().replace(/^m\/?s\.?\s+/, '').replace(/\b(pvt|private|ltd|limited|llp)\b\.?/g, '').replace(/[^a-z0-9]/g, '')

async function companyOf(session: Session, companyId: string) {
  await BookkeepingCompanyService.requireOwned(session, companyId)
  const [co] = await rawTx().select().from(deCompanies).where(eq(deCompanies.id, companyId))
  if (!co) throw ApiError.notFound('No such company.')
  return co
}

/** The party's Books ledger: by GSTIN first, else by name. */
async function partyLedgerFor(companyId: string, name: string, gstin: string): Promise<string | null> {
  const ledgers = await prisma.bookkeepingLedger.findMany({ where: { tallyCompanyId: companyId, ...alive }, select: { id: true, name: true, gstin: true } })
  const g = gstin.trim().toUpperCase()
  return (g && ledgers.find((l) => (l.gstin ?? '').toUpperCase() === g)?.id) || ledgers.find((l) => key(l.name) === key(name) && key(name))?.id || null
}

async function loadOrder(session: Session, companyId: string, source: OrderSource, refId: string): Promise<OrderView> {
  const co = await companyOf(session, companyId)
  if (source === 'document') {
    if (!co.clientId) throw ApiError.notFound('This company has no client, so it has no client documents.')
    const [d] = await rawTx().select().from(clientDocuments)
      .where(and(eq(clientDocuments.id, refId), eq(clientDocuments.clientId, co.clientId), inArray(clientDocuments.docType, ['purchase_order', 'sales_order'])))
    if (!d) throw ApiError.notFound('No such order document for this client.')
    const o = d.result?.order
    const kind: OrderKind = d.docType === 'sales_order' ? 'sales' : 'purchase'
    return {
      source, refId, kind, number: o?.order_no || d.fileName, date: iso(o?.date) ?? iso(d.period), party: o?.party || d.party || '', partyGstin: o?.party_gstin ?? '',
      partyLedgerId: o ? await partyLedgerFor(companyId, o.party, o.party_gstin) : null, placeOfSupply: o?.place_of_supply ?? '',
      lines: o ? orderLinesFromFacts(o) : [],
      charges: (o?.charges ?? []).map((c) => ({ label: c.label, amountPaise: Math.round(num(c.amount) * 100), gstRateBp: Math.round(num(c.gst_rate) * 100) })),
      totalPaise: Math.round(num(o?.total) * 100), read: Boolean(o), fileName: d.fileName,
    }
  }
  const v = await BookkeepingVoucherService.get(session, companyId, refId)
  if (v.voucher_type_code !== 'purchase_order' && v.voucher_type_code !== 'sales_order') throw ApiError.badRequest('Only a purchase order or a sales order can be converted.')
  const party = v.party_ledger_id ? await prisma.bookkeepingLedger.findFirst({ where: { id: v.party_ledger_id }, select: { name: true, gstin: true } }) : null
  return {
    source, refId, kind: v.voucher_type_code === 'sales_order' ? 'sales' : 'purchase', number: v.voucher_number, date: v.date,
    party: party?.name ?? v.party_name ?? '', partyGstin: party?.gstin ?? '', partyLedgerId: v.party_ledger_id, placeOfSupply: v.place_of_supply ?? '',
    lines: (v.items ?? []).map((i) => ({
      description: i.description || i.stock_item_name, hsn: i.hsn_code ?? '', unit: '', qtyMilli: i.qty_milli, ratePaise: i.rate_paise,
      discountPaise: i.discount_paise, gstRateBp: i.gst_rate_bp, amountPaise: i.amount_paise,
    })),
    charges: [], totalPaise: v.grand_total_paise, read: true, fileName: null,
  }
}

/** The invoices made from an order, with what each billed and whether it still stands (active, not altered). */
async function conversionsOf(companyId: string, source: OrderSource, refId: string): Promise<{ views: ConversionView[]; billed: BilledInvoice[] }> {
  const rows = await rawTx().select().from(deOrderConversions)
    .where(and(eq(deOrderConversions.tallyCompanyId, companyId), eq(deOrderConversions.orderSource, source), eq(deOrderConversions.orderRefId, refId)))
  if (!rows.length) return { views: [], billed: [] }
  const vouchers = await prisma.bookkeepingVoucher.findMany({
    where: { id: { in: rows.map((r) => r.invoiceVoucherId) } },
    select: { id: true, voucherNumber: true, referenceNumber: true, voucherTypeCode: true, date: true, status: true, version: true, deletedAt: true, taxableValuePaise: true, grandTotalPaise: true },
  })
  const byId = new Map(vouchers.map((v) => [v.id, v]))
  const views: ConversionView[] = [], billed: BilledInvoice[] = []
  for (const r of rows.sort((a, b) => +a.createdAt - +b.createdAt)) {
    const v = byId.get(r.invoiceVoucherId)
    const active = Boolean(v && v.status === 'active' && !v.deletedAt)
    const altered = Boolean(v && Number(v.version) !== r.invoiceVersion)
    const lines = (r.lines as { orderLine: number | null; description: string; qtyMilli: number; taxablePaise: number }[])
    views.push({
      id: r.id, invoiceVoucherId: r.invoiceVoucherId,
      invoiceNumber: v ? (v.voucherTypeCode === 'purchase' ? v.referenceNumber || v.voucherNumber : v.voucherNumber) : '(deleted)',
      invoiceDate: v?.date ?? '', invoiceStatus: !v || v.deletedAt ? 'deleted' : v.status, altered,
      taxablePaise: Number(v?.taxableValuePaise ?? 0), totalPaise: Number(v?.grandTotalPaise ?? 0),
      overrideReason: r.overrideReason, createdAt: r.createdAt.toISOString(), createdBy: r.createdByUserId,
      lines: lines.map((l) => ({ orderLine: l.orderLine, description: l.description, qtyMilli: l.qtyMilli, taxablePaise: l.taxablePaise })),
    })
    billed.push({ active, altered, currentTaxablePaise: Number(v?.taxableValuePaise ?? 0), lines })
  }
  return { views, billed }
}

export interface OrderListRow {
  source: OrderSource; refId: string; number: string; date: string | null; party: string; read: boolean; fileName: string | null
  orderValuePaise: number; billedPaise: number; remainingPaise: number; status: OrderBalance['status'] | 'not_read'; invoices: number
}

/** Every purchase (or sales) order of the company: the client's order documents and the order vouchers in Books. */
export async function listOrders(session: Session, companyId: string, kind: OrderKind): Promise<OrderListRow[]> {
  const co = await companyOf(session, companyId)
  const refs: { source: OrderSource; refId: string }[] = []
  if (co.clientId) {
    const docs = await rawTx().select({ id: clientDocuments.id }).from(clientDocuments)
      .where(and(eq(clientDocuments.clientId, co.clientId), eq(clientDocuments.docType, ORDER_TYPE[kind]), inArray(clientDocuments.status, ['sorted', 'checked'])))
    refs.push(...docs.map((d) => ({ source: 'document' as const, refId: d.id })))
  }
  const vs = await prisma.bookkeepingVoucher.findMany({ where: { tallyCompanyId: companyId, voucherTypeCode: ORDER_TYPE[kind], status: 'active', ...alive }, select: { id: true } })
  refs.push(...vs.map((v) => ({ source: 'voucher' as const, refId: v.id })))
  const out: OrderListRow[] = []
  for (const r of refs) {
    const o = await loadOrder(session, companyId, r.source, r.refId)
    const { billed } = await conversionsOf(companyId, r.source, r.refId)
    const b = orderBalance(o, billed)
    out.push({
      source: r.source, refId: r.refId, number: o.number, date: o.date, party: o.party, read: o.read, fileName: o.fileName,
      orderValuePaise: b.orderedPaise, billedPaise: b.billedPaise, remainingPaise: b.remainingPaise,
      status: o.read ? b.status : 'not_read', invoices: billed.filter((x) => x.active).length,
    })
  }
  return out.sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''))
}

/** One order with what is left on it and the invoices made from it (the conversion screen). */
export async function getOrder(session: Session, companyId: string, source: OrderSource, refId: string) {
  const order = await loadOrder(session, companyId, source, refId)
  const { views, billed } = await conversionsOf(companyId, source, refId)
  const co = await companyOf(session, companyId)
  return { order, balance: orderBalance(order, billed), conversions: views, companyState: stateCodeOf({ gstin: co.gstin, state: co.state }) }
}

export interface ConvertInput {
  idempotencyKey: string
  partyLedgerId: string
  invoiceNumber: string
  invoiceDate: string
  placeOfSupply: string | null
  tradeLedgerId: string
  lines: InvoiceLineDraft[]
  charges: ChargeDraft[]
  roundOffPaise: number | null
  overrideReason: string | null
  narration: string | null
  /** what the person said when the two states are not known (User login); a known state always decides */
  interStateIfUnknown?: boolean | null
}

const ROUND_OFF = { name: 'Round Off', under: 'Indirect Expenses' }

/**
 * Posts the invoice the person confirmed. All-or-nothing, one conversion of an order at a time (advisory lock), and a
 * second submit of the same form (same idempotency key) returns the first invoice instead of posting another.
 */
export async function convertOrder(session: Session, companyId: string, source: OrderSource, refId: string, input: ConvertInput) {
  return prisma.$transaction(async () => {
    await lockSequence(null, `order-convert:${companyId}:${source}:${refId}`)
    const [seen] = await rawTx().select().from(deOrderConversions).where(eq(deOrderConversions.idempotencyKey, input.idempotencyKey))
    if (seen) return { voucher: await BookkeepingVoucherService.get(session, companyId, seen.invoiceVoucherId), duplicate: true }

    const co = await companyOf(session, companyId)
    const order = await loadOrder(session, companyId, source, refId)
    if (!order.read) throw ApiError.unprocessable('order_not_read', 'The order\'s lines have not been read yet: read the order first.')
    const invoiceDate = iso(input.invoiceDate)
    if (!invoiceDate) throw ApiError.badRequest('The invoice date is required.')
    if (!input.invoiceNumber.trim()) throw ApiError.badRequest(order.kind === 'purchase' ? "The supplier's bill number is required." : 'The invoice number is required.')
    if (!input.lines.length) throw ApiError.badRequest('An invoice needs at least one line.')
    for (const [i, l] of input.lines.entries()) {
      if (!l.description.trim()) throw ApiError.badRequest(`Line ${i + 1}: a description is required.`)
      if (!(l.qtyMilli > 0)) throw ApiError.badRequest(`Line ${i + 1}: the quantity must be more than 0.`)
      if (l.ratePaise < 0 || l.discountPaise < 0 || l.gstRateBp < 0 || l.cessPaise < 0) throw ApiError.badRequest(`Line ${i + 1}: amounts cannot be negative.`)
      if (l.orderLine != null && !order.lines[l.orderLine]) throw ApiError.badRequest(`Line ${i + 1}: it points to an order line that does not exist.`)
    }
    for (const c of input.charges) if (!c.ledgerId || !(c.amountPaise > 0) || !c.label.trim()) throw ApiError.badRequest('Every charge needs a description, a ledger and an amount.')

    const ledgers = await prisma.bookkeepingLedger.findMany({ where: { tallyCompanyId: companyId, ...alive }, select: { id: true, name: true, gstin: true, state: true, taxConfigJson: true } })
    const ledger = (id: string) => ledgers.find((l) => l.id === id)
    const party = ledger(input.partyLedgerId)
    if (!party) throw ApiError.badRequest(`Choose the ${order.kind === 'purchase' ? 'supplier' : 'customer'} ledger.`)
    if (!ledger(input.tradeLedgerId)) throw ApiError.badRequest(`Choose the ${order.kind === 'purchase' ? 'purchase' : 'sales'} ledger.`)
    for (const c of input.charges) if (!ledger(c.ledgerId)) throw ApiError.badRequest(`The ledger for "${c.label}" is not in these Books.`)

    const inter = isInterState({ flow: order.kind === 'sales' ? 'outward' : 'inward', companyState: stateCodeOf({ gstin: co.gstin, state: co.state }) || null, partyState: stateCodeOf(party) || null, placeOfSupply: input.placeOfSupply }) ?? input.interStateIfUnknown ?? null
    const taxed = input.lines.some((l) => l.gstRateBp > 0) || input.charges.some((c) => c.gstRateBp > 0)
    if (taxed && inter == null) throw ApiError.unprocessable('state_unknown', "Set the company's state (or GSTIN), the party's GSTIN or the place of supply first — CGST/SGST or IGST cannot be decided.")
    const calc = computeInvoice(input.lines, input.charges, inter ?? false, input.roundOffPaise)
    const { billed } = await conversionsOf(companyId, source, refId)
    const balance = orderBalance(order, billed)
    const comparison = compareWithOrder(order, balance, calc, inter ?? false)
    if ((comparison.exceedsQuantity || comparison.exceedsValue) && !input.overrideReason?.trim()) {
      throw ApiError.unprocessable('exceeds_order', `This invoice bills more than is left on ${order.number}${comparison.exceedsQuantity ? ' (quantity)' : ''}${comparison.exceedsValue ? ' (value)' : ''}: correct it, or give the reason to bill more.`, { comparison })
    }

    // The accounting lines, built from the confirmed invoice (the same split the voucher editor uses).
    const purchase = order.kind === 'purchase'
    const side: 'dr' | 'cr' = purchase ? 'dr' : 'cr'
    const other: 'dr' | 'cr' = purchase ? 'cr' : 'dr'
    const t = calc.totals
    const taxLedger = (component: 'cgst' | 'sgst' | 'igst' | 'cess') => {
      const l = ledgers.find((x) => { const c = parseTaxConfig(x.taxConfigJson); return c.gst_component === component && c.gst_direction === (purchase ? 'input' : 'output') })
      if (!l) throw ApiError.unprocessable('tax_ledger_missing', `No ${purchase ? 'Input' : 'Output'} ${component.toUpperCase()} ledger in these Books.`)
      return l.id
    }
    const entries: EntryInput[] = [
      { ledgerId: input.partyLedgerId, entryType: other, amountPaise: t.totalPaise, isPartyLedger: true, billAllocations: [{ billRef: input.invoiceNumber.trim(), method: 'new', amountPaise: t.totalPaise }] },
    ]
    if (t.linesTaxablePaise) entries.push({ ledgerId: input.tradeLedgerId, entryType: side, amountPaise: t.linesTaxablePaise })
    for (const c of calc.charges) entries.push({ ledgerId: c.ledgerId, entryType: side, amountPaise: c.amountPaise, narration: c.label })
    for (const [component, amount] of [['cgst', t.cgstPaise], ['sgst', t.sgstPaise], ['igst', t.igstPaise], ['cess', t.cessPaise]] as const) {
      if (amount) entries.push({ ledgerId: taxLedger(component), entryType: side, amountPaise: amount })
    }
    if (t.roundOffPaise) {
      let ro = ledgers.find((l) => /^round(ing)?[\s-]*off/i.test(l.name))?.id
      if (!ro) {
        const g = await prisma.bookkeepingGroup.findFirst({ where: { tallyCompanyId: companyId, name: ROUND_OFF.under, ...alive }, select: { id: true } })
        if (!g) throw ApiError.unprocessable('round_off_ledger_missing', 'Create a Round Off ledger first.')
        ro = (await prisma.bookkeepingLedger.create({ data: { tallyCompanyId: companyId, name: ROUND_OFF.name, groupId: g.id } })).id
      }
      // Rounding up adds to the invoice: on the purchase / sales side; rounding down, on the other.
      entries.push({ ledgerId: ro, entryType: t.roundOffPaise > 0 ? side : other, amountPaise: Math.abs(t.roundOffPaise) })
    }
    const what = purchase ? 'purchase order' : 'sales order'
    const narration = [input.narration?.trim(), `Against ${what} ${order.number}`, calc.lines.map((l) => `${l.description} × ${l.qtyMilli / 1000}`).join('; ')].filter(Boolean).join(' · ')
    const posted = await postVoucher(companyId, {
      voucherTypeCode: purchase ? 'purchase' : 'sales', date: invoiceDate,
      // A sales invoice is numbered by the business (its number is the voucher number); a purchase keeps the
      // supplier's bill number as its reference and the order number in the narration.
      voucherNumber: purchase ? undefined : input.invoiceNumber.trim(),
      referenceNumber: purchase ? input.invoiceNumber.trim() : order.number, referenceDate: purchase ? invoiceDate : order.date,
      narration, partyLedgerId: input.partyLedgerId, placeOfSupply: input.placeOfSupply?.trim() || null, roundOffPaise: t.roundOffPaise, entries,
    }, session.userId)
    const voucher = await BookkeepingVoucherService.get(session, companyId, posted.id)
    await rawTx().insert(deOrderConversions).values({
      firmId: session.firmId, tallyCompanyId: companyId, orderKind: order.kind, orderSource: source, orderRefId: refId, orderNumber: order.number,
      invoiceVoucherId: posted.id, invoiceVersion: voucher.version, idempotencyKey: input.idempotencyKey,
      lines: calc.lines.map((l) => ({ orderLine: l.orderLine, description: l.description, hsn: l.hsn, unit: l.unit, qtyMilli: l.qtyMilli, ratePaise: l.ratePaise, discountPaise: l.discountPaise, gstRateBp: l.gstRateBp, cessPaise: l.cessPaise, taxablePaise: l.taxablePaise })),
      charges: calc.charges, totals: t, comparison, overrideReason: input.overrideReason?.trim() || null, createdByUserId: session.userId,
    })
    return { voucher, duplicate: false, comparison }
  })
}
