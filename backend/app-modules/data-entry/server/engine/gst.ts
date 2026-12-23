import { and, deCapturePostings, eq, inArray, sql, transactions } from '@ledgerlens/db'
import { prisma, alive, rawTx } from '../lib/prisma'
import { isValidGstin } from '../../../tools/server/lib/identifiers'
import { ledgerBalances } from './balances'
import { parseTaxConfig } from './posting'
import { applyBp } from './primitives'
import { numify, toNum } from '../lib/money'
import { gstCreditPosition, sumHeads, type GstHeads } from './gstCredit'

/**
 * GST — every figure here is derived from posted vouchers and from the
 * tax configuration on the ledgers/items involved. No rate is hardcoded:
 * a line's rate rides on the stock item (gstRateBp) or on the TallyTaxRate
 * master, and the tax amount itself comes off the posted tax ledgers.
 *
 * STATUS VOCABULARY (spec §11). A return produced here is PREPARED, and
 * may be VALIDATED and EXPORTED. It is never "filed": this module has no
 * GSTN integration, and says so rather than implying one.
 */
export type ReturnStatus = 'prepared' | 'validated' | 'exported'

export interface GstComponentTotals {
  cgstPaise: number
  sgstPaise: number
  igstPaise: number
  cessPaise: number
}

const ZERO: GstComponentTotals = { cgstPaise: 0, sgstPaise: 0, igstPaise: 0, cessPaise: 0 }

export interface GstSummary {
  from: string | null
  to: string | null
  /**
   * ITC that can be used: on purchases less debit notes and on expense bills, without what is on hold and without the
   * credit of reverse-charge tax not yet paid (both shown in `credit`).
   */
  input: GstComponentTotals & { totalPaise: number }
  /** Output tax on sales vouchers less credit notes in the period. */
  output: GstComponentTotals & { totalPaise: number }
  /** Output − input, per component. Positive = payable, negative = credit. */
  net: GstComponentTotals & { totalPaise: number }
  ledgers: {
    ledgerId: string
    ledgerName: string
    component: string
    direction: string
    debitPaise: number
    creditPaise: number
    closingPaise: number
  }[]
  outwardTaxableValuePaise: number
  inwardTaxableValuePaise: number
  /** Where the usable ITC comes from: booked − on hold − reverse charge not yet paid = input. */
  credit: {
    booked: GstComponentTotals & { totalPaise: number }
    onExpensesPaise: number
    onHold: GstComponentTotals & { totalPaise: number }
    reverseChargeUnpaid: GstComponentTotals & { totalPaise: number }
  }
  /** Tax the client owes on reverse-charge supplies: paid in cash, never from credit. Not part of output or net. */
  reverseCharge: GstComponentTotals & { taxableValuePaise: number; totalPaise: number; paidPaise: number; unpaidPaise: number }
}

const componentsOf = (h: GstHeads): GstComponentTotals & { totalPaise: number } =>
  ({ cgstPaise: h.cgst, sgstPaise: h.sgst, igstPaise: h.igst, cessPaise: h.cess, totalPaise: sumHeads(h) })

/** Voucher types whose GST is a supply (outward) or a credit (inward). Notes reverse their side. */
const OUTWARD_TYPES = ['sales', 'credit_note']
const INWARD_TYPES = ['purchase', 'debit_note']
const REVERSING_TYPES = new Set(['credit_note', 'debit_note'])

/**
 * GST position for a period. Output tax and ITC come from the voucher
 * lines of sales, purchase, credit-note and debit-note vouchers (the same
 * source GSTR-1 reads) — a credit note reduces output, a debit note
 * (purchase return) reduces ITC — and ITC also from expense bills, less
 * what is on hold or not yet earned (see gstCredit.ts). Tax payments and
 * set-off journals move the GST ledgers but are not supplies, so they
 * never touch these figures. The ledger rows are listed for reference only.
 */
export async function gstSummary(companyId: string, filter: { from?: string | null; to?: string | null } = {}): Promise<GstSummary> {
  const dateFilter = filter.from || filter.to
    ? { date: { ...(filter.from ? { gte: filter.from } : {}), ...(filter.to ? { lte: filter.to } : {}) } }
    : {}
  const [ledgerRows, balances, byType, position] = await Promise.all([
    prisma.bookkeepingLedger.findMany({
      where: { tallyCompanyId: companyId, ...alive, NOT: { taxConfigJson: null } },
      select: { id: true, name: true, taxConfigJson: true },
    }),
    ledgerBalances(companyId, filter),
    prisma.bookkeepingVoucher.groupBy({
      by: ['voucherTypeCode'],
      where: { tallyCompanyId: companyId, status: 'active', ...alive, voucherTypeCode: { in: [...OUTWARD_TYPES, ...INWARD_TYPES] }, ...dateFilter },
      _sum: { taxableValuePaise: true, cgstPaise: true, sgstPaise: true, igstPaise: true, cessPaise: true },
    }),
    gstCreditPosition(companyId, filter),
  ])
  const balanceById = new Map(balances.map((b) => [b.ledgerId, b]))

  const input = { ...ZERO, totalPaise: 0 }
  const output = { ...ZERO, totalPaise: 0 }
  let outwardTaxableValuePaise = 0
  let inwardTaxableValuePaise = 0
  for (const g of byType) {
    const sign = REVERSING_TYPES.has(g.voucherTypeCode) ? -1 : 1
    const outward = OUTWARD_TYPES.includes(g.voucherTypeCode)
    const bucket = outward ? output : input
    const s = g._sum
    const c = {
      cgstPaise: sign * toNum(s.cgstPaise ?? 0),
      sgstPaise: sign * toNum(s.sgstPaise ?? 0),
      igstPaise: sign * toNum(s.igstPaise ?? 0),
      cessPaise: sign * toNum(s.cessPaise ?? 0),
    }
    bucket.cgstPaise += c.cgstPaise
    bucket.sgstPaise += c.sgstPaise
    bucket.igstPaise += c.igstPaise
    bucket.cessPaise += c.cessPaise
    bucket.totalPaise += c.cgstPaise + c.sgstPaise + c.igstPaise + c.cessPaise
    const taxable = sign * toNum(s.taxableValuePaise ?? 0)
    if (outward) outwardTaxableValuePaise += taxable
    else inwardTaxableValuePaise += taxable
  }

  const booked: GstHeads = {
    cgst: input.cgstPaise + position.expense.cgst, sgst: input.sgstPaise + position.expense.sgst,
    igst: input.igstPaise + position.expense.igst, cess: input.cessPaise + position.expense.cess,
  }
  const held = position.onHold, pending = position.reverseCharge.pendingCredit
  Object.assign(input, componentsOf({
    cgst: booked.cgst - held.cgst - pending.cgst, sgst: booked.sgst - held.sgst - pending.sgst,
    igst: booked.igst - held.igst - pending.igst, cess: booked.cess - held.cess - pending.cess,
  }))
  inwardTaxableValuePaise += position.expenseTaxablePaise
  const rcmDue = componentsOf(position.reverseCharge.due)

  const ledgers: GstSummary['ledgers'] = []
  for (const l of ledgerRows) {
    const cfg = parseTaxConfig(l.taxConfigJson)
    if (!cfg.gst_component) continue
    const b = balanceById.get(l.id)
    if (!b) continue
    const direction = cfg.gst_direction ?? (b.debitPaise >= b.creditPaise ? 'input' : 'output')
    ledgers.push({
      ledgerId: l.id, ledgerName: l.name, component: cfg.gst_component, direction,
      debitPaise: b.debitPaise, creditPaise: b.creditPaise, closingPaise: b.closingPaise,
    })
  }

  return {
    from: filter.from ?? null,
    to: filter.to ?? null,
    input,
    output,
    net: {
      cgstPaise: output.cgstPaise - input.cgstPaise,
      sgstPaise: output.sgstPaise - input.sgstPaise,
      igstPaise: output.igstPaise - input.igstPaise,
      cessPaise: output.cessPaise - input.cessPaise,
      totalPaise: output.totalPaise - input.totalPaise,
    },
    ledgers: ledgers.sort((a, b) => a.direction.localeCompare(b.direction) || a.ledgerName.localeCompare(b.ledgerName)),
    outwardTaxableValuePaise,
    inwardTaxableValuePaise,
    credit: { booked: componentsOf(booked), onExpensesPaise: sumHeads(position.expense), onHold: componentsOf(held), reverseChargeUnpaid: componentsOf(pending) },
    reverseCharge: { ...rcmDue, taxableValuePaise: position.reverseCharge.taxablePaise, paidPaise: position.reverseCharge.paidPaise, unpaidPaise: rcmDue.totalPaise - position.reverseCharge.paidPaise },
  }
}

export interface Gstr1Invoice {
  voucherId: string
  voucherNumber: string
  date: string
  partyName: string | null
  partyGstin: string | null
  placeOfSupply: string | null
  taxableValuePaise: number
  cgstPaise: number
  sgstPaise: number
  igstPaise: number
  cessPaise: number
  invoiceValuePaise: number
  voucherTypeCode: string
}

export interface HsnSummaryRow {
  hsnCode: string
  description: string
  uqc: string
  qtyMilli: number
  rateBp: number
  taxableValuePaise: number
  cgstPaise: number
  sgstPaise: number
  igstPaise: number
  cessPaise: number
}

export interface Gstr1 {
  status: ReturnStatus
  period: { from: string; to: string }
  b2b: Gstr1Invoice[]
  b2cl: Gstr1Invoice[]
  b2cs: Gstr1Invoice[]
  creditNotes: Gstr1Invoice[]
  hsn: HsnSummaryRow[]
  totals: { taxableValuePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number; cessPaise: number; invoiceCount: number }
  exceptions: { voucherId: string; voucherNumber: string; issue: string }[]
}

/**
 * B2CL threshold: inter-state supply to an unregistered person whose INVOICE
 * value is more than ₹1 lakh for invoices from 1 Aug 2024 (Notification
 * 12/2024-CT); ₹2.5 lakh before that.
 */
export function b2clThresholdPaise(invoiceDate: string): number {
  return invoiceDate >= '2024-08-01' ? 1_00_000_00 : 2_50_000_00
}

/**
 * The GSTIN each invoice prints, for vouchers made from one. A customer registered in two states is one party in Books
 * with one GSTIN on it; the return needs the registration the invoice was made to.
 */
type Printed = { gstin: string | null; hsn: { hsn: string; taxablePaise: number }[] }
async function printedOnInvoices(companyId: string, voucherIds: string[]): Promise<Map<string, Printed>> {
  if (!voucherIds.length) return new Map()
  const rows = await rawTx().select({ id: deCapturePostings.voucherId, gstin: sql<string | null>`upper(trim(${transactions.billTax}->>'partyGstin'))`, hsn: sql<Printed['hsn'] | null>`${transactions.billTax}->'hsn'` })
    .from(deCapturePostings).innerJoin(transactions, eq(transactions.id, deCapturePostings.transactionId))
    .where(and(eq(deCapturePostings.tallyCompanyId, companyId), eq(deCapturePostings.status, 'posted'), inArray(deCapturePostings.voucherId, voucherIds)))
  return new Map(rows.flatMap((r) => (r.id ? [[r.id, { gstin: r.gstin && isValidGstin(r.gstin) ? r.gstin : null, hsn: Array.isArray(r.hsn) ? r.hsn : [] }] as const] : [])))
}

/** The GST rate an invoice's tax was worked out at: the nearest rate of the law, else the figure itself. */
function nearestRateBp(taxPaise: number, taxablePaise: number): number {
  const bp = Math.round((taxPaise * 10_000) / taxablePaise)
  return [0, 10, 25, 150, 300, 500, 600, 750, 1200, 1800, 2800, 4000].find((r) => Math.abs(r - bp) <= Math.max(5, Math.ceil(20_000 / taxablePaise))) ?? bp
}

/**
 * GSTR-1 working — outward supplies for a period, split the way the
 * return is split. Exceptions (missing GSTIN, missing place of supply)
 * are surfaced rather than silently defaulted.
 */
export async function gstr1(companyId: string, from: string, to: string): Promise<Gstr1> {
  const loaded = await prisma.bookkeepingVoucher.findMany({
    where: {
      tallyCompanyId: companyId, status: 'active', ...alive,
      voucherTypeCode: { in: ['sales', 'credit_note'] },
      date: { gte: from, lte: to },
    },
    select: {
      id: true, voucherNumber: true, date: true, placeOfSupply: true, voucherTypeCode: true,
      taxableValuePaise: true, cgstPaise: true, sgstPaise: true, igstPaise: true, cessPaise: true, grandTotalPaise: true,
      partyLedger: { select: { name: true, gstin: true, state: true } },
      items: { select: { hsnCode: true, gstRateBp: true, qtyMilli: true, amountPaise: true, cgstPaise: true, sgstPaise: true, igstPaise: true, cessPaise: true, stockItem: { select: { name: true, unit: { select: { name: true } } } } } },
    },
    orderBy: { date: 'asc' },
  })
  const vouchers = loaded.map((v) => ({
    ...numify(v, 'taxableValuePaise', 'cgstPaise', 'sgstPaise', 'igstPaise', 'cessPaise', 'grandTotalPaise'),
    items: v.items.map((it) => numify(it, 'amountPaise', 'cgstPaise', 'sgstPaise', 'igstPaise', 'cessPaise')),
  }))

  const own = await prisma.bookkeepingCompany.findFirst({ where: { id: companyId }, select: { gstin: true } })
  const home = /^\d{2}(?=[A-Z]{5}\d{4}[A-Z])/.exec((own?.gstin ?? '').trim().toUpperCase())?.[0] ?? null
  const printed = await printedOnInvoices(companyId, loaded.map((v) => v.id))
  const map = (v: typeof vouchers[number]): Gstr1Invoice => ({
    voucherId: v.id,
    voucherNumber: v.voucherNumber,
    date: v.date,
    partyName: v.partyLedger?.name ?? null,
    partyGstin: printed.get(v.id)?.gstin ?? v.partyLedger?.gstin ?? null,
    // CGST + SGST is charged only on a supply inside the client's own state: that is its place of supply.
    placeOfSupply: v.placeOfSupply ?? (v.cgstPaise > 0 && v.sgstPaise > 0 && v.igstPaise === 0 ? home : null),
    taxableValuePaise: v.taxableValuePaise,
    cgstPaise: v.cgstPaise,
    sgstPaise: v.sgstPaise,
    igstPaise: v.igstPaise,
    cessPaise: v.cessPaise,
    invoiceValuePaise: v.grandTotalPaise,
    voucherTypeCode: v.voucherTypeCode,
  })

  const b2b: Gstr1Invoice[] = []
  const b2cl: Gstr1Invoice[] = []
  const b2cs: Gstr1Invoice[] = []
  const creditNotes: Gstr1Invoice[] = []
  const exceptions: Gstr1['exceptions'] = []
  const hsnAcc = new Map<string, HsnSummaryRow>()

  for (const v of vouchers) {
    const row = map(v)
    if (v.voucherTypeCode === 'credit_note') creditNotes.push(row)
    else if (row.partyGstin) b2b.push(row)
    else if (row.invoiceValuePaise > b2clThresholdPaise(row.date) && row.igstPaise > 0) b2cl.push(row)
    else b2cs.push(row)

    if (!row.placeOfSupply) exceptions.push({ voucherId: v.id, voucherNumber: v.voucherNumber, issue: 'Place of supply is not set.' })
    if (!row.partyGstin && row.invoiceValuePaise > b2clThresholdPaise(row.date)) {
      exceptions.push({ voucherId: v.id, voucherNumber: v.voucherNumber, issue: `Invoice above ₹${row.date >= '2024-08-01' ? '1' : '2.5'} lakh with no counter-party GSTIN.` })
    }
    if (row.taxableValuePaise > 0 && row.cgstPaise + row.sgstPaise + row.igstPaise === 0) {
      exceptions.push({ voucherId: v.id, voucherNumber: v.voucherNumber, issue: 'Taxable value with no tax posted — check the tax ledgers.' })
    }

    // An invoice entered from its document has no stock lines: its codes are the ones it prints.
    const codes = v.items.length ? [] : printed.get(v.id)?.hsn ?? []
    if (codes.length && codes.reduce((n, c) => n + c.taxablePaise, 0) === v.taxableValuePaise) {
      const sign = v.voucherTypeCode === 'credit_note' ? -1 : 1
      const left = { cgstPaise: v.cgstPaise, sgstPaise: v.sgstPaise, igstPaise: v.igstPaise, cessPaise: v.cessPaise }
      const rateBp = nearestRateBp(v.cgstPaise + v.sgstPaise + v.igstPaise, v.taxableValuePaise)
      codes.forEach((c, i) => {
        const k = `${c.hsn}|${rateBp}`
        if (!hsnAcc.has(k)) hsnAcc.set(k, { hsnCode: c.hsn, description: '', uqc: 'NA', qtyMilli: 0, rateBp, taxableValuePaise: 0, cgstPaise: 0, sgstPaise: 0, igstPaise: 0, cessPaise: 0 })
        const h = hsnAcc.get(k)!
        h.taxableValuePaise += sign * c.taxablePaise
        for (const t of ['cgstPaise', 'sgstPaise', 'igstPaise', 'cessPaise'] as const) {
          // The last code takes what is left, so the codes always add up to the invoice's tax.
          const part = i === codes.length - 1 ? left[t] : Math.round((v[t] * c.taxablePaise) / v.taxableValuePaise)
          left[t] -= part
          h[t] += sign * part
        }
      })
    }

    for (const it of v.items) {
      if (!it.hsnCode) {
        exceptions.push({ voucherId: v.id, voucherNumber: v.voucherNumber, issue: `HSN/SAC missing on "${it.stockItem.name}".` })
        continue
      }
      const k = `${it.hsnCode}|${it.gstRateBp}`
      if (!hsnAcc.has(k)) {
        hsnAcc.set(k, {
          hsnCode: it.hsnCode, description: it.stockItem.name, uqc: it.stockItem.unit?.name ?? 'NOS',
          qtyMilli: 0, rateBp: it.gstRateBp, taxableValuePaise: 0, cgstPaise: 0, sgstPaise: 0, igstPaise: 0, cessPaise: 0,
        })
      }
      const h = hsnAcc.get(k)!
      h.qtyMilli += it.qtyMilli
      h.taxableValuePaise += it.amountPaise
      h.cgstPaise += it.cgstPaise
      h.sgstPaise += it.sgstPaise
      h.igstPaise += it.igstPaise
      h.cessPaise += it.cessPaise
    }
  }

  const totals = vouchers.reduce(
    (a, v) => {
      const sign = v.voucherTypeCode === 'credit_note' ? -1 : 1
      return {
        taxableValuePaise: a.taxableValuePaise + sign * v.taxableValuePaise,
        cgstPaise: a.cgstPaise + sign * v.cgstPaise,
        sgstPaise: a.sgstPaise + sign * v.sgstPaise,
        igstPaise: a.igstPaise + sign * v.igstPaise,
        cessPaise: a.cessPaise + sign * v.cessPaise,
        invoiceCount: a.invoiceCount + 1,
      }
    },
    { taxableValuePaise: 0, cgstPaise: 0, sgstPaise: 0, igstPaise: 0, cessPaise: 0, invoiceCount: 0 },
  )

  return {
    status: exceptions.length ? 'prepared' : 'validated',
    period: { from, to },
    b2b, b2cl, b2cs, creditNotes,
    hsn: Array.from(hsnAcc.values()).sort((a, b) => a.hsnCode.localeCompare(b.hsnCode)),
    totals,
    exceptions,
  }
}

export interface Gstr3b {
  status: ReturnStatus
  period: { from: string; to: string }
  /** 3.1(a) Outward taxable supplies (other than zero rated, nil and exempted). */
  outwardTaxableSupplies: { taxableValuePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number; cessPaise: number }
  /** 3.1(d) Inward supplies liable to reverse charge: the client's own liability, paid in cash. */
  reverseCharge: GstSummary['reverseCharge']
  /** ITC that can be used: on hold and unpaid reverse-charge credit left out (listed in itcNotAvailable). */
  itcAvailable: { cgstPaise: number; sgstPaise: number; igstPaise: number; cessPaise: number; totalPaise: number }
  itcNotAvailable: { onHold: GstSummary['credit']['onHold']; reverseChargeUnpaid: GstSummary['credit']['reverseChargeUnpaid'] }
  /** 5.1 / 6.1 net tax payable in cash after ITC set-off (without reverse charge). */
  netPayable: { cgstPaise: number; sgstPaise: number; igstPaise: number; cessPaise: number; totalPaise: number }
  /** Everything to pay in cash for the period: net payable + reverse charge. */
  totalCashPayablePaise: number
  inwardSupplies: { taxableValuePaise: number }
  note: string
}

/** GSTR-3B working from the same posted vouchers GSTR-1 reads. */
export async function gstr3b(companyId: string, from: string, to: string): Promise<Gstr3b> {
  const s = await gstSummary(companyId, { from, to })
  const p = gstSetOff(
    { igst: s.output.igstPaise, cgst: s.output.cgstPaise, sgst: s.output.sgstPaise, cess: s.output.cessPaise },
    { igst: s.input.igstPaise, cgst: s.input.cgstPaise, sgst: s.input.sgstPaise, cess: s.input.cessPaise },
  ).payable
  return {
    status: 'prepared',
    period: { from, to },
    outwardTaxableSupplies: {
      taxableValuePaise: s.outwardTaxableValuePaise,
      cgstPaise: s.output.cgstPaise, sgstPaise: s.output.sgstPaise,
      igstPaise: s.output.igstPaise, cessPaise: s.output.cessPaise,
    },
    itcAvailable: {
      cgstPaise: s.input.cgstPaise, sgstPaise: s.input.sgstPaise,
      igstPaise: s.input.igstPaise, cessPaise: s.input.cessPaise, totalPaise: s.input.totalPaise,
    },
    reverseCharge: s.reverseCharge,
    itcNotAvailable: { onHold: s.credit.onHold, reverseChargeUnpaid: s.credit.reverseChargeUnpaid },
    netPayable: componentsOf(p),
    totalCashPayablePaise: sumHeads(p) + s.reverseCharge.totalPaise,
    inwardSupplies: { taxableValuePaise: s.inwardTaxableValuePaise },
    note: 'Prepared from the sales, purchase, credit-note, debit-note and expense vouchers of the period; GST payments and set-off journals are not supplies and are left out. Credit on hold is not claimed; reverse-charge tax is paid in cash, and its credit counts once the payment is posted to GST Payable on Reverse Charge. Credit is set off as the CGST Act ss. 49 / 49A and rule 88A order it: IGST credit first (IGST, then CGST, then SGST), then CGST credit (CGST, then IGST) and SGST credit (SGST, then IGST); CGST and SGST never offset each other; cess only against cess.',
  }
}

type Heads = { igst: number; cgst: number; sgst: number; cess: number }
/**
 * GST set-off of input credit against output tax (CGST Act ss. 49, 49A; rule 88A). Returns the cash payable per head
 * and the credit left to carry forward.
 */
export function gstSetOff(output: Heads, input: Heads): { payable: Heads; carried: Heads } {
  const due = { ...output }, credit = { ...input }
  const apply = (from: keyof Heads, to: keyof Heads) => {
    const n = Math.min(Math.max(credit[from], 0), Math.max(due[to], 0))
    credit[from] -= n
    due[to] -= n
  }
  apply('igst', 'igst'); apply('igst', 'cgst'); apply('igst', 'sgst')
  apply('cgst', 'cgst'); apply('cgst', 'igst')
  apply('sgst', 'sgst'); apply('sgst', 'igst')
  apply('cess', 'cess')
  const pos = (h: Heads): Heads => ({ igst: Math.max(h.igst, 0), cgst: Math.max(h.cgst, 0), sgst: Math.max(h.sgst, 0), cess: Math.max(h.cess, 0) })
  return { payable: pos(due), carried: pos(credit) }
}

/**
 * Split a taxable amount into its GST components for a supply. Intra-state
 * supplies split the rate into CGST + SGST; inter-state charge IGST. The
 * rate itself is always passed in — never assumed.
 */
export function splitGst(taxablePaise: number, rateBp: number, interState: boolean, cessBp = 0) {
  const total = applyBp(taxablePaise, rateBp)
  const cess = cessBp ? applyBp(taxablePaise, cessBp) : 0
  if (interState) return { cgstPaise: 0, sgstPaise: 0, igstPaise: total, cessPaise: cess }
  const half = Math.round(total / 2)
  return { cgstPaise: half, sgstPaise: total - half, igstPaise: 0, cessPaise: cess }
}

/** Where the cash part of a set-off is owed (the same ledger a GST challan pays). */
export const GST_PAYABLE = { name: 'GST Payable', group: 'Duties & Taxes' }
const CESS_LEDGERS = { input: 'input cess', output: 'output cess' }

/**
 * The month's GST set-off journal (Tally's "GST adjustment"), from the authoritative Books balances up to `periodEnd`:
 *   Dr every Output GST ledger (its whole balance — the tax is discharged)
 *   Cr every Input GST ledger by the credit used (the order of ss. 49 / 49A and rule 88A, see gstSetOff)
 *   Cr GST Payable by what is left to pay in cash (the GST challan then clears it).
 * Credit not used stays on the Input ledgers. Reverse-charge GST is not set off: it must be paid in cash.
 * One journal per period end (its reference); a second call for the same period posts nothing.
 */
export async function gstSetOffJournal(
  companyId: string, periodEnd: string, actorUserId: string | null,
  post: (input: { voucherTypeCode: string; date: string; referenceNumber: string; narration: string; entries: { ledgerId: string; entryType: 'dr' | 'cr'; amountPaise: number }[] }) => Promise<{ id: string }>,
  /**
   * Set when the month's set-off is already posted and may be stale (bills of the month entered after it): it is worked
   * out again from the Books without it and, when different, the same voucher is altered (its history kept). Only a
   * set-off the automation made and no person has changed is ever altered.
   */
  refresh?: { actor: string; alter: (voucherId: string, input: { voucherTypeCode: string; date: string; referenceNumber: string; narration: string; entries: { ledgerId: string; entryType: 'dr' | 'cr'; amountPaise: number }[] }) => Promise<unknown> },
): Promise<{ voucherId: string | null; payable: { igst: number; cgst: number; sgst: number; cess: number }; note: string }> {
  const zero = { igst: 0, cgst: 0, sgst: 0, cess: 0 }
  const ref = `GST-SETOFF-${periodEnd}`
  const done = await prisma.bookkeepingVoucher.findFirst({ where: { tallyCompanyId: companyId, referenceNumber: ref, status: 'active', ...alive }, select: { id: true, createdByUserId: true, modifiedByUserId: true, entries: { select: { ledgerId: true, entryType: true, amountPaise: true } } } })
  const ownAuto = !!done && !!refresh && done.createdByUserId === refresh.actor && (done.modifiedByUserId == null || done.modifiedByUserId === refresh.actor)
  if (done && !ownAuto) return { voucherId: done.id, payable: zero, note: `GST set-off for ${periodEnd} is already posted` }
  const ledgers = await prisma.bookkeepingLedger.findMany({ where: { tallyCompanyId: companyId, ...alive }, select: { id: true, name: true, taxConfigJson: true, groupId: true } })
  type Side = 'input' | 'output'
  const tagged: { id: string; side: Side; head: 'igst' | 'cgst' | 'sgst' | 'cess' }[] = []
  for (const l of ledgers) {
    const cfg = parseTaxConfig(l.taxConfigJson)
    if (cfg.gst_component && cfg.gst_direction && ['igst', 'cgst', 'sgst'].includes(cfg.gst_component)) tagged.push({ id: l.id, side: cfg.gst_direction as Side, head: cfg.gst_component as 'igst' | 'cgst' | 'sgst' })
    else if (l.name.trim().toLowerCase() === CESS_LEDGERS.input) tagged.push({ id: l.id, side: 'input', head: 'cess' })
    else if (l.name.trim().toLowerCase() === CESS_LEDGERS.output) tagged.push({ id: l.id, side: 'output', head: 'cess' })
  }
  if (!tagged.length) return { voucherId: null, payable: zero, note: 'No GST ledgers in Books' }
  const bal = new Map((await ledgerBalances(companyId, { to: periodEnd, ledgerIds: tagged.map((t) => t.id) })).map((b) => [b.ledgerId, b.closingPaise]))
  // Re-working a posted set-off: the Books as they would be without it.
  for (const e of done?.entries ?? []) if (bal.has(e.ledgerId)) bal.set(e.ledgerId, (bal.get(e.ledgerId) ?? 0) - (e.entryType === 'dr' ? 1 : -1) * Number(e.amountPaise))
  const output = { ...zero }, input = { ...zero }
  for (const t of tagged) {
    const c = bal.get(t.id) ?? 0
    if (t.side === 'output') output[t.head] += Math.max(-c, 0) // a credit balance is tax owed
    else input[t.head] += Math.max(c, 0) // a debit balance is credit available
  }
  const owed = output.igst + output.cgst + output.sgst + output.cess
  if (!owed) return { voucherId: done?.id ?? null, payable: zero, note: done ? `GST set-off for ${periodEnd} is already posted` : `No output GST to set off up to ${periodEnd}` }
  const r = gstSetOff(output, input)
  const used = { igst: input.igst - r.carried.igst, cgst: input.cgst - r.carried.cgst, sgst: input.sgst - r.carried.sgst, cess: input.cess - r.carried.cess }
  const entries: { ledgerId: string; entryType: 'dr' | 'cr'; amountPaise: number }[] = []
  // Each head's output / input may sit on more than one ledger: take each ledger's own balance, in order.
  for (const head of ['igst', 'cgst', 'sgst', 'cess'] as const) {
    for (const t of tagged.filter((x) => x.side === 'output' && x.head === head)) {
      const owedHere = Math.max(-(bal.get(t.id) ?? 0), 0)
      if (owedHere) entries.push({ ledgerId: t.id, entryType: 'dr', amountPaise: owedHere })
    }
    let left = used[head]
    for (const t of tagged.filter((x) => x.side === 'input' && x.head === head)) {
      const take = Math.min(left, Math.max(bal.get(t.id) ?? 0, 0))
      if (take) entries.push({ ledgerId: t.id, entryType: 'cr', amountPaise: take })
      left -= take
    }
  }
  const cash = r.payable.igst + r.payable.cgst + r.payable.sgst + r.payable.cess
  if (cash) {
    let payable = ledgers.find((l) => l.name.trim().toLowerCase() === GST_PAYABLE.name.toLowerCase())
    if (!payable) {
      const g = await prisma.bookkeepingGroup.findFirst({ where: { tallyCompanyId: companyId, name: GST_PAYABLE.group, ...alive }, select: { id: true } })
      const made = await prisma.bookkeepingLedger.create({ data: { tallyCompanyId: companyId, name: GST_PAYABLE.name, groupId: g!.id } })
      payable = { ...made, taxConfigJson: null }
    }
    entries.push({ ledgerId: payable.id, entryType: 'cr', amountPaise: cash })
  }
  const input2 = {
    voucherTypeCode: 'journal', date: periodEnd, referenceNumber: ref, entries,
    narration: `GST set-off up to ${periodEnd}: output ₹${(owed / 100).toFixed(2)}, input credit used ₹${((owed - cash) / 100).toFixed(2)}, payable in cash ₹${(cash / 100).toFixed(2)}`,
  }
  if (done) {
    const sig = (xs: { ledgerId: string; entryType: string; amountPaise: number | bigint }[]) => xs.map((e) => `${e.ledgerId}:${e.entryType}:${Number(e.amountPaise)}`).sort().join('|')
    if (sig(done.entries) === sig(entries)) return { voucherId: done.id, payable: r.payable, note: `GST set-off for ${periodEnd} is already posted` }
    await refresh!.alter(done.id, input2)
    return { voucherId: done.id, payable: r.payable, note: `GST set-off for ${periodEnd} worked out again with the month's later bills: cash payable ₹${(cash / 100).toFixed(2)}` }
  }
  const v = await post(input2)
  void actorUserId
  return { voucherId: v.id, payable: r.payable, note: `GST set-off posted for ${periodEnd}: cash payable ₹${(cash / 100).toFixed(2)}` }
}
