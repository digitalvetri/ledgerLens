import { Prisma } from '../lib/prisma'
import { prisma, alive, currentCtx } from '../lib/prisma'
import { and, deVouchers, eq, firms, isNull, ne, or, sql } from '@ledgerlens/db'
import { ApiError } from '../lib/http'
import { lockSequence } from '../lib/sequence'
import { assertDate } from './primitives'
import { toNum } from '../lib/money'
import { GST_STATES } from '../../ui-auditos/lib/gst-states'
import { flowOf, gstinState, isInterState, lineValue, splitTax } from './voucherMath'

/** new = a bill raised; against = settles a bill; advance = paid before the bill; on_account = not tied to a bill. */
const BILL_METHODS = new Set(['new', 'against', 'advance', 'on_account'])

const stateCodeOfName = (name: string | null | undefined): string | null => {
  const n = String(name ?? '').trim().toLowerCase()
  return (n && GST_STATES.find(([, x]) => x.toLowerCase() === n)?.[0]) || null
}

/**
 * THE POSTING ENGINE — the single writer of Tally financial state.
 *
 * Nothing else in the module inserts a TallyVoucher, a TallyVoucherEntry,
 * a TallyVoucherItem or a TallyBillAllocation. Sales, purchases, payroll
 * and imports are all callers of postVoucher(); that is what makes
 * "reports derive from transactions" true rather than aspirational.
 *
 * Guarantees, all enforced inside one Prisma transaction:
 *   1. Total debit == total credit for any type that affects accounts.
 *   2. Every ledger / stock item / godown referenced belongs to the same
 *      company as the voucher (multi-company isolation).
 *   3. The date falls inside an OPEN financial year of that company and
 *      is not before books-begin-from.
 *   4. The voucher number is unique per (company, type) and is allocated
 *      from the type's own counter in the same transaction.
 *   5. Either everything lands or nothing does — a half-written voucher
 *      is not reachable.
 */

type Tx = Prisma.TransactionClient

export interface BillAllocationInput {
  billRef: string
  /** new | against | advance | on_account */
  method?: string
  amountPaise: number
  dueDate?: string | null
}

export interface EntryInput {
  ledgerId: string
  entryType: 'dr' | 'cr'
  amountPaise: number
  narration?: string | null
  isPartyLedger?: boolean
  costCentre?: string | null
  bankDate?: string | null
  billAllocations?: BillAllocationInput[]
  /** Foreign side of the line, for display and audit only (amountPaise stays the INR posting). */
  currency?: string | null
  foreignAmountMinor?: number | null
  exchangeRate?: string | null
}

export interface ItemInput {
  stockItemId: string
  godownId?: string | null
  batchId?: string | null
  /** in | out */
  direction: 'in' | 'out'
  qtyMilli: number
  ratePaise?: number
  discountPct?: number
  discountPaise?: number
  /** Taxable value; computed from qty x rate - discount when omitted. */
  amountPaise?: number
  hsnCode?: string | null
  gstRateBp?: number
  cgstPaise?: number
  sgstPaise?: number
  igstPaise?: number
  cessPaise?: number
  salesLedgerId?: string | null
  description?: string | null
}

export interface PostVoucherInput {
  voucherTypeId?: string
  voucherTypeCode?: string
  date: string
  voucherNumber?: string
  referenceNumber?: string | null
  referenceDate?: string | null
  narration?: string | null
  partyLedgerId?: string | null
  placeOfSupply?: string | null
  dueDate?: string | null
  roundOffPaise?: number
  /** Source-document currency and the rate typed on it (display and audit only). */
  currency?: string | null
  exchangeRate?: string | null
  entries?: EntryInput[]
  items?: ItemInput[]
}

export interface LedgerTaxConfig {
  gst_component?: 'cgst' | 'sgst' | 'igst' | 'cess'
  gst_direction?: 'input' | 'output'
  [k: string]: unknown
}

export function parseTaxConfig(json: string | null | undefined): LedgerTaxConfig {
  if (!json) return {}
  try {
    const v = JSON.parse(json) as unknown
    return v && typeof v === 'object' ? (v as LedgerTaxConfig) : {}
  } catch {
    return {}
  }
}

/** Resolve the open FY that contains `date`, or explain why none does. */
export async function resolveFinancialYear(tx: Tx, companyId: string, date: string) {
  const fys = await tx.bookkeepingFinancialYear.findMany({ where: { tallyCompanyId: companyId } })
  const fy = fys.find((f) => date >= f.startDate && date <= f.endDate)
  if (!fy) {
    throw ApiError.unprocessable(
      'no_financial_year',
      `No financial year covers ${date}. Create the financial year before posting into it.`,
    )
  }
  if (fy.closed) {
    throw ApiError.unprocessable('financial_year_closed', `Financial year ${fy.label} is closed. Reopen it to post.`)
  }
  return fy
}

/**
 * Allocate the next number for a voucher type. Runs inside the posting
 * transaction. The row update alone did NOT serialise concurrent posts: it
 * wrote `currentNumber + 1` from the value read before the update, so two
 * posts both wrote the same number. Take the per-type lock, then re-read
 * the counter (lib/sequence.ts).
 */
export async function allocateVoucherNumber(
  tx: Tx,
  voucherType: { id: string; prefix: string | null; suffix: string | null; startNumber: number; currentNumber: number; numberingMethod: string },
  manual?: string,
  fy?: { id: string },
): Promise<string> {
  if (voucherType.numberingMethod === 'manual') {
    if (!manual || !manual.trim()) {
      throw ApiError.badRequest('This voucher type uses manual numbering — a voucher number is required.')
    }
    return manual.trim()
  }
  if (manual && manual.trim()) {
    // An explicit number on an auto type is honoured (imports, corrections)
    // but never advances the counter.
    return manual.trim()
  }
  const label = (n: number) => `${voucherType.prefix ?? ''}${String(n).padStart(4, '0')}${voucherType.suffix ?? ''}`
  if (!fy) {
    // No year given (older callers): one running series per type.
    await lockSequence(tx, `voucher_no:${voucherType.id}`)
    const fresh = await tx.bookkeepingVoucherType.findUniqueOrThrow({ where: { id: voucherType.id }, select: { currentNumber: true, startNumber: true } })
    let next = Math.max(fresh.currentNumber + 1, fresh.startNumber)
    while (await tx.bookkeepingVoucher.findFirst({ where: { voucherTypeId: voucherType.id, voucherNumber: label(next) }, select: { id: true } })) next++
    await tx.bookkeepingVoucherType.update({ where: { id: voucherType.id }, data: { currentNumber: next } })
    return label(next)
  }
  // Numbering restarts each financial year (Tally). A year that already had vouchers before per-year numbering
  // carries on from the type's old running counter, so no historical number is ever reused or changed.
  await lockSequence(tx, `voucher_no:${voucherType.id}:${fy.id}`)
  const year = await tx.bookkeepingFinancialYear.findUniqueOrThrow({ where: { id: fy.id }, select: { voucherCounters: true } })
  const counters = { ...((year.voucherCounters as Record<string, number> | null) ?? {}) }
  const type = await tx.bookkeepingVoucherType.findUniqueOrThrow({ where: { id: voucherType.id }, select: { currentNumber: true, startNumber: true } })
  let last = counters[voucherType.id]
  if (last == null) {
    const older = await tx.bookkeepingVoucher.findFirst({ where: { voucherTypeId: voucherType.id, financialYearId: fy.id }, select: { id: true } })
    last = older ? Math.max(type.currentNumber, type.startNumber - 1) : type.startNumber - 1
  }
  let next = Math.max(last + 1, type.startNumber)
  // User login: a deleted voucher does not count. The series goes on after the last voucher still there; the deleted one
  // stays in the history under a marked number, so the number is free. (A firm's books keep their gaps, as an audit expects.)
  const { tx: db, firmId } = currentCtx()
  const [firm] = await db.select({ kind: firms.kind }).from(firms).where(eq(firms.id, firmId))
  if (firm?.kind === 'user') {
    const inSeries = and(eq(deVouchers.firmId, firmId), eq(deVouchers.voucherTypeId, voucherType.id), eq(deVouchers.financialYearId, fy.id))
    const there = await db.select({ number: deVouchers.voucherNumber }).from(deVouchers).where(and(inSeries, ne(deVouchers.status, 'cancelled'), isNull(deVouchers.deletedAt)))
    const pre = voucherType.prefix ?? '', suf = voucherType.suffix ?? ''
    const used = there.map((v) => (v.number.startsWith(pre) && v.number.endsWith(suf) ? v.number.slice(pre.length, v.number.length - suf.length) : '')).filter((n) => /^\d{1,9}$/.test(n)).map(Number)
    // (A bill number typed by hand, far ahead of the series, does not pull it along.)
    next = Math.max(0, ...used.filter((n) => n <= last!), type.startNumber - 1) + 1
    const taken = new Set(there.map((v) => v.number))
    while (taken.has(label(next))) next++
    await db.update(deVouchers).set({ voucherNumber: sql`${deVouchers.voucherNumber} || ' (deleted ' || left(${deVouchers.id}::text, 8) || ')'` })
      .where(and(inSeries, eq(deVouchers.voucherNumber, label(next)), or(eq(deVouchers.status, 'cancelled'), sql`${deVouchers.deletedAt} is not null`)))
  }
  // A number already written by hand (import, correction) is skipped, so the series never jams on it.
  while (await tx.bookkeepingVoucher.findFirst({ where: { voucherTypeId: voucherType.id, financialYearId: fy.id, voucherNumber: label(next) }, select: { id: true } })) next++
  counters[voucherType.id] = next
  await tx.bookkeepingFinancialYear.update({ where: { id: fy.id }, data: { voucherCounters: counters } })
  if (next > type.currentNumber) await tx.bookkeepingVoucherType.update({ where: { id: voucherType.id }, data: { currentNumber: next } })
  return label(next)
}

interface ValidatedLines {
  entries: EntryInput[]
  items: ItemInput[]
  totalDebit: number
  totalCredit: number
  taxable: number
  cgst: number
  sgst: number
  igst: number
  cess: number
  grandTotal: number
}

/**
 * Validate the lines against the company's own masters and roll up the
 * header totals. Tax totals are DERIVED: from the stock lines when the
 * voucher has them, otherwise from the ledgers the entries touch whose
 * taxConfigJson declares a GST component. No rate is hardcoded here.
 */
async function validateAndRollUp(
  tx: Tx,
  companyId: string,
  type: { code: string; affectsAccounts: boolean; affectsStock: boolean; isOrder: boolean },
  input: PostVoucherInput,
): Promise<ValidatedLines> {
  const entries = input.entries ?? []
  const items = input.items ?? []

  if (type.affectsAccounts && entries.length < 2) {
    throw ApiError.unprocessable('unbalanced', 'An accounting voucher needs at least one debit and one credit line.')
  }
  if (!type.affectsAccounts && entries.length > 0 && !type.isOrder) {
    // Delivery notes / stock journals carry no accounting effect.
    throw ApiError.unprocessable('not_accounting', `A ${type.code} voucher does not post accounting entries.`)
  }
  if (items.length > 0 && !type.affectsStock && !type.isOrder) {
    throw ApiError.unprocessable('not_inventory', `A ${type.code} voucher does not carry stock lines.`)
  }

  // ── Ledgers: existence + company ownership in ONE query ──────────────
  const ledgerIds = Array.from(new Set([
    ...entries.map((e) => e.ledgerId),
    ...items.map((i) => i.salesLedgerId).filter((x): x is string => Boolean(x)),
    ...(input.partyLedgerId ? [input.partyLedgerId] : []),
  ]))
  const ledgers = ledgerIds.length
    ? await tx.bookkeepingLedger.findMany({
        where: { id: { in: ledgerIds }, tallyCompanyId: companyId, ...alive },
        select: { id: true, name: true, gstin: true, state: true, groupId: true, taxConfigJson: true, active: true, group: { select: { name: true, nature: true, affectsPL: true } } },
      })
    : []
  const ledgerById = new Map(ledgers.map((l) => [l.id, l]))
  // Top-level group of each ledger: a ledger under a sub-group of Sales / Purchase Accounts is still a sales /
  // purchase ledger for the taxable value.
  const groupRows = ledgers.length
    ? await tx.bookkeepingGroup.findMany({ where: { tallyCompanyId: companyId, ...alive }, select: { id: true, name: true, parentGroupId: true } })
    : []
  const groupById = new Map(groupRows.map((g) => [g.id, g]))
  const topGroupName = (groupId: string, fallback: string) => {
    let g = groupById.get(groupId)
    for (let i = 0; g?.parentGroupId && i < 20; i++) g = groupById.get(g.parentGroupId) ?? g
    return g?.name ?? fallback
  }
  for (const id of ledgerIds) {
    if (!ledgerById.has(id)) {
      throw ApiError.unprocessable('unknown_ledger', 'A ledger on this voucher does not belong to this company.')
    }
  }
  const inactive = ledgers.find((l) => !l.active)
  if (inactive) throw ApiError.unprocessable('inactive_ledger', `Ledger "${inactive.name}" is inactive.`)

  // ── Stock masters: existence + company ownership ────────────────────
  if (items.length) {
    const itemIds = Array.from(new Set(items.map((i) => i.stockItemId)))
    const stock = await tx.bookkeepingStockItem.findMany({
      where: { id: { in: itemIds }, tallyCompanyId: companyId, ...alive }, select: { id: true },
    })
    if (stock.length !== itemIds.length) {
      throw ApiError.unprocessable('unknown_stock_item', 'A stock item on this voucher does not belong to this company.')
    }
    const godownIds = Array.from(new Set(items.map((i) => i.godownId).filter((x): x is string => Boolean(x))))
    if (godownIds.length) {
      const gds = await tx.bookkeepingGodown.findMany({
        where: { id: { in: godownIds }, tallyCompanyId: companyId, ...alive }, select: { id: true },
      })
      if (gds.length !== godownIds.length) {
        throw ApiError.unprocessable('unknown_godown', 'A godown on this voucher does not belong to this company.')
      }
    }
    const batchIds = Array.from(new Set(items.map((i) => i.batchId).filter((x): x is string => Boolean(x))))
    if (batchIds.length) {
      const bs = await tx.bookkeepingStockBatch.findMany({
        where: { id: { in: batchIds }, tallyCompanyId: companyId }, select: { id: true },
      })
      if (bs.length !== batchIds.length) {
        throw ApiError.unprocessable('unknown_batch', 'A batch on this voucher does not belong to this company.')
      }
    }
  }

  // ── Accounting roll-up ──────────────────────────────────────────────
  let totalDebit = 0
  let totalCredit = 0
  let cgst = 0, sgst = 0, igst = 0, cess = 0
  let salesPurchaseValue = 0
  // An invoice that sells a fixed asset: its value is what the buyer pays, not the asset's cost or the profit on it.
  let assetOut = false, received = 0, roundOff = 0

  for (const e of entries) {
    if (!Number.isInteger(e.amountPaise) || e.amountPaise <= 0) {
      throw ApiError.badRequest('Every voucher line must carry a positive amount in paise.')
    }
    if (e.entryType === 'dr') totalDebit += e.amountPaise
    else if (e.entryType === 'cr') totalCredit += e.amountPaise
    else throw ApiError.badRequest('Entry type must be dr or cr.')
    // Bills split the line they sit on: each part positive, the parts never
    // more than the line — or outstandings and ageing stop meaning anything.
    let allocated = 0
    for (const b of e.billAllocations ?? []) {
      if (!Number.isInteger(b.amountPaise) || b.amountPaise <= 0) {
        throw ApiError.unprocessable('invalid_bill_allocation', `Bill allocation ${b.billRef ?? ''} must carry a positive amount.`.trim())
      }
      allocated += b.amountPaise
    }
    if (allocated > e.amountPaise) {
      throw ApiError.unprocessable(
        'invalid_bill_allocation',
        `Bill allocations (${(allocated / 100).toFixed(2)}) exceed the line amount (${(e.amountPaise / 100).toFixed(2)}).`,
      )
    }

    const led = ledgerById.get(e.ledgerId)!
    const cfg = parseTaxConfig(led.taxConfigJson)
    const signed = e.entryType === 'dr' ? e.amountPaise : -e.amountPaise
    if (cfg.gst_component === 'cgst') cgst += Math.abs(signed)
    else if (cfg.gst_component === 'sgst') sgst += Math.abs(signed)
    else if (cfg.gst_component === 'igst') igst += Math.abs(signed)
    else if (cfg.gst_component === 'cess') cess += Math.abs(signed)
    else if (['Sales Accounts', 'Purchase Accounts'].includes(topGroupName(led.groupId, led.group.name))) {
      salesPurchaseValue += e.amountPaise
    } else if (topGroupName(led.groupId, led.group.name) === 'Fixed Assets') {
      if (e.entryType === 'cr') assetOut = true
    } else if (!led.group.affectsPL) {
      received += signed
    } else if (/^round(ing)?[ -]?off/i.test(led.name)) roundOff += signed
  }

  if (type.affectsAccounts && totalDebit !== totalCredit) {
    throw ApiError.unprocessable(
      'unbalanced',
      `Voucher is out of balance: debit ${(totalDebit / 100).toFixed(2)} vs credit ${(totalCredit / 100).toFixed(2)}.`,
    )
  }

  // ── Stock roll-up. When the voucher carries stock lines they are the
  //    authority for taxable value and per-line tax. ────────────────────
  let itemTaxable = 0
  let itemCgst = 0, itemSgst = 0, itemIgst = 0, itemCess = 0
  for (const i of items) {
    if (!Number.isInteger(i.qtyMilli) || i.qtyMilli <= 0) {
      throw ApiError.badRequest('Every stock line needs a positive quantity.')
    }
    if (i.direction !== 'in' && i.direction !== 'out') {
      throw ApiError.badRequest('Stock line direction must be in or out.')
    }
    const gross = Math.round(((i.ratePaise ?? 0) * i.qtyMilli) / 1000)
    const discount = i.discountPaise ?? Math.round((gross * (i.discountPct ?? 0)) / 100)
    const taxable = i.amountPaise ?? gross - discount
    itemTaxable += taxable
    itemCgst += i.cgstPaise ?? 0
    itemSgst += i.sgstPaise ?? 0
    itemIgst += i.igstPaise ?? 0
    itemCess += i.cessPaise ?? 0
  }

  // Server-side GST check: each stock line's tax must be its rate on its taxable value, split CGST+SGST or IGST by
  // the supplier's state against the place of supply — the browser's figures are not trusted on their own.
  const flow = flowOf(type.code)
  if (flow && items.some((i) => i.gstRateBp)) {
    const company = await tx.bookkeepingCompany.findFirst({ where: { id: companyId }, select: { gstin: true, state: true } })
    const party = input.partyLedgerId ? ledgerById.get(input.partyLedgerId) : undefined
    const inter = isInterState({
      flow,
      companyState: gstinState(company?.gstin) ?? stateCodeOfName(company?.state),
      partyState: gstinState(party?.gstin) ?? stateCodeOfName(party?.state),
      placeOfSupply: input.placeOfSupply,
    })
    for (const i of items) {
      if (!i.gstRateBp) continue
      const taxableValue = i.amountPaise ?? lineValue(i.ratePaise ?? 0, i.qtyMilli, i.discountPct ?? 0) - (i.discountPaise ?? 0)
      const given = { c: i.cgstPaise ?? 0, s: i.sgstPaise ?? 0, g: i.igstPaise ?? 0 }
      if (!given.c && !given.s && !given.g) continue // untaxed line: nothing to check
      if (inter == null) {
        if (given.g && (given.c || given.s)) throw ApiError.unprocessable('tax_mismatch', 'A line cannot carry both IGST and CGST/SGST.')
        continue
      }
      const want = splitTax(taxableValue, i.gstRateBp, inter)
      const off = (a: number, b: number) => Math.abs(a - b) > 1
      if (off(given.c, want.cgst_paise) || off(given.s, want.sgst_paise) || off(given.g, want.igst_paise)) {
        throw ApiError.unprocessable('tax_mismatch', inter
          ? `This is an inter-state supply: IGST ${(want.igst_paise / 100).toFixed(2)} expected on a stock line, not CGST/SGST (or a different amount).`
          : `This is an intra-state supply: CGST ${(want.cgst_paise / 100).toFixed(2)} + SGST ${(want.sgst_paise / 100).toFixed(2)} expected on a stock line.`)
      }
    }
  }
  const assetSale = type.code === 'sales' && assetOut && !items.length && !salesPurchaseValue && received > 0
  const taxable = items.length ? itemTaxable : assetSale ? received - cgst - sgst - igst - cess + roundOff : salesPurchaseValue
  if (items.length && type.affectsAccounts) {
    // Where both exist they must agree — otherwise the stock report and
    // the P&L would tell two different stories about the same invoice.
    if (itemCgst || itemSgst || itemIgst || itemCess) {
      if (itemCgst !== cgst || itemSgst !== sgst || itemIgst !== igst || itemCess !== cess) {
        throw ApiError.unprocessable(
          'tax_mismatch',
          'Tax on the stock lines does not match the tax ledgers posted on this voucher.',
        )
      }
    }
  }

  const grandTotal = assetSale ? received : type.affectsAccounts ? totalDebit : taxable + itemCgst + itemSgst + itemIgst + itemCess

  return {
    entries, items, totalDebit, totalCredit,
    taxable,
    cgst: items.length && !type.affectsAccounts ? itemCgst : cgst,
    sgst: items.length && !type.affectsAccounts ? itemSgst : sgst,
    igst: items.length && !type.affectsAccounts ? itemIgst : igst,
    cess: items.length && !type.affectsAccounts ? itemCess : cess,
    grandTotal,
  }
}

export interface PostedVoucher {
  id: string
  voucherNumber: string
  voucherTypeCode: string
  date: string
}

/** No voucher may sit before the day the books begin (post, alter and restore alike). */
async function assertAfterBooksBegin(tx: Tx, companyId: string, date: string) {
  const company = await tx.bookkeepingCompany.findFirst({ where: { id: companyId }, select: { booksBeginFrom: true } })
  if (company && date < company.booksBeginFrom) {
    throw ApiError.unprocessable('before_books_begin', `Books begin on ${company.booksBeginFrom}; ${date} is earlier.`)
  }
}

/** Create and post a voucher. Atomic; returns the header identity. */
export async function postVoucher(
  companyId: string,
  input: PostVoucherInput,
  actorUserId: string | null,
): Promise<PostedVoucher> {
  assertDate(input.date)
  const company = await prisma.bookkeepingCompany.findFirst({
    where: { id: companyId, ...alive }, select: { id: true, booksBeginFrom: true },
  })
  if (!company) throw ApiError.notFound('No such company.')
  if (input.date < company.booksBeginFrom) {
    throw ApiError.unprocessable('before_books_begin', `Books begin on ${company.booksBeginFrom}; ${input.date} is earlier.`)
  }

  return prisma.$transaction(async (tx) => {
    const type = input.voucherTypeId
      ? await tx.bookkeepingVoucherType.findFirst({ where: { id: input.voucherTypeId, tallyCompanyId: companyId, ...alive } })
      : await tx.bookkeepingVoucherType.findFirst({
          where: { tallyCompanyId: companyId, code: input.voucherTypeCode ?? '', ...alive },
          orderBy: { createdAt: 'asc' },
        })
    if (!type) throw ApiError.unprocessable('unknown_voucher_type', 'No such voucher type for this company.')
    if (!type.active) throw ApiError.unprocessable('inactive_voucher_type', `Voucher type "${type.name}" is inactive.`)

    const fy = await resolveFinancialYear(tx, companyId, input.date)
    const rolled = await validateAndRollUp(tx, companyId, type, input)
    const voucherNumber = await allocateVoucherNumber(tx, type, input.voucherNumber, fy)

    const clash = await tx.bookkeepingVoucher.findFirst({
      where: { tallyCompanyId: companyId, voucherTypeId: type.id, financialYearId: fy.id, voucherNumber },
      select: { id: true },
    })
    if (clash) throw ApiError.conflict('duplicate_voucher_number', `Voucher number ${voucherNumber} already exists for ${type.name} in ${fy.label}.`)

    const voucher = await tx.bookkeepingVoucher.create({
      data: {
        tallyCompanyId: companyId,
        financialYearId: fy.id,
        voucherTypeId: type.id,
        voucherTypeCode: type.code,
        voucherNumber,
        date: input.date,
        referenceNumber: input.referenceNumber?.trim() || null,
        referenceDate: input.referenceDate || null,
        narration: input.narration?.trim() || null,
        partyLedgerId: input.partyLedgerId || null,
        placeOfSupply: input.placeOfSupply || null,
        dueDate: input.dueDate || null,
        totalDebitPaise: rolled.totalDebit,
        totalCreditPaise: rolled.totalCredit,
        taxableValuePaise: rolled.taxable,
        cgstPaise: rolled.cgst,
        sgstPaise: rolled.sgst,
        igstPaise: rolled.igst,
        cessPaise: rolled.cess,
        roundOffPaise: input.roundOffPaise ?? 0,
        grandTotalPaise: rolled.grandTotal,
        ...foreignHeader(input),
        createdByUserId: actorUserId,
      },
    })

    await writeLines(tx, companyId, voucher.id, voucher.date, rolled)

    await tx.bookkeepingVoucherRevision.create({
      data: {
        tallyCompanyId: companyId,
        voucherId: voucher.id,
        version: 1,
        action: 'created',
        afterJson: JSON.stringify(snapshotOf(voucher, rolled)),
        actorUserId,
      },
    })

    return { id: voucher.id, voucherNumber, voucherTypeCode: type.code, date: voucher.date }
  })
}

/**
 * The foreign side of an imported document: kept for display and audit.
 * Nothing reads it for balances — every report reads the INR paise.
 * INR (or no currency) stores nothing, as before.
 */
function foreignHeader(input: PostVoucherInput) {
  const currency = input.currency?.trim().toUpperCase()
  if (!currency || currency === 'INR') return {}
  return { currency, exchangeRate: input.exchangeRate ? new Prisma.Decimal(input.exchangeRate) : null }
}
function foreignLine(e: EntryInput) {
  const currency = e.currency?.trim().toUpperCase()
  if (!currency || currency === 'INR') return {}
  return {
    currency,
    foreignAmountMinor: e.foreignAmountMinor ?? null,
    exchangeRate: e.exchangeRate ? new Prisma.Decimal(e.exchangeRate) : null,
  }
}

/** Write entries, bill allocations and stock lines for a voucher. */
async function writeLines(tx: Tx, companyId: string, voucherId: string, date: string, rolled: ValidatedLines) {
  let position = 0
  for (const e of rolled.entries) {
    const entry = await tx.bookkeepingVoucherEntry.create({
      data: {
        tallyCompanyId: companyId,
        voucherId,
        ledgerId: e.ledgerId,
        entryType: e.entryType,
        amountPaise: e.amountPaise,
        narration: e.narration?.trim() || null,
        position: position++,
        isPartyLedger: e.isPartyLedger ?? false,
        costCentre: e.costCentre || null,
        bankDate: e.bankDate || null,
        ...foreignLine(e),
      },
    })
    for (const b of e.billAllocations ?? []) {
      if (!b.billRef?.trim()) throw ApiError.badRequest('A bill allocation needs a bill reference.')
      const method = b.method ?? 'new'
      if (!BILL_METHODS.has(method)) throw ApiError.unprocessable('invalid_bill_allocation', `Unknown bill allocation method "${method}".`)
      if (method === 'against') {
        // Settling a bill: it must exist on this ledger, and not be settled beyond what is pending.
        const prior = await tx.bookkeepingBillAllocation.findMany({
          where: { tallyCompanyId: companyId, ledgerId: e.ledgerId, billRef: b.billRef.trim(), voucher: { status: 'active', ...alive }, NOT: { voucherId } },
          select: { method: true, amountPaise: true },
        })
        // A bill pending when the books began (bill-wise opening) is billed too.
        const opening = await tx.bookkeepingOpeningBill.findMany({ where: { tallyCompanyId: companyId, ledgerId: e.ledgerId, billRef: b.billRef.trim() }, select: { amountPaise: true } })
        const billed = prior.filter((x) => x.method === 'new').reduce((n, x) => n + toNum(x.amountPaise), 0) + opening.reduce((n, x) => n + toNum(x.amountPaise), 0)
        const settled = prior.filter((x) => x.method === 'against').reduce((n, x) => n + toNum(x.amountPaise), 0)
        if (billed && settled + b.amountPaise > billed) {
          throw ApiError.unprocessable('over_settled', `Bill ${b.billRef.trim()} has only ${((billed - settled) / 100).toFixed(2)} pending; ${(b.amountPaise / 100).toFixed(2)} cannot be settled against it. Put the excess on account or as an advance.`)
        }
      }
      await tx.bookkeepingBillAllocation.create({
        data: {
          tallyCompanyId: companyId,
          voucherId,
          voucherEntryId: entry.id,
          ledgerId: e.ledgerId,
          billRef: b.billRef.trim(),
          method,
          amountPaise: b.amountPaise,
          dueDate: b.dueDate || null,
          date,
        },
      })
    }
  }

  let ipos = 0
  for (const i of rolled.items) {
    const gross = Math.round(((i.ratePaise ?? 0) * i.qtyMilli) / 1000)
    const discount = i.discountPaise ?? Math.round((gross * (i.discountPct ?? 0)) / 100)
    await tx.bookkeepingVoucherItem.create({
      data: {
        tallyCompanyId: companyId,
        voucherId,
        stockItemId: i.stockItemId,
        godownId: i.godownId || null,
        batchId: i.batchId || null,
        direction: i.direction,
        qtyMilli: i.qtyMilli,
        ratePaise: i.ratePaise ?? 0,
        discountPct: i.discountPct ?? 0,
        discountPaise: discount,
        amountPaise: i.amountPaise ?? gross - discount,
        hsnCode: i.hsnCode || null,
        gstRateBp: i.gstRateBp ?? 0,
        cgstPaise: i.cgstPaise ?? 0,
        sgstPaise: i.sgstPaise ?? 0,
        igstPaise: i.igstPaise ?? 0,
        cessPaise: i.cessPaise ?? 0,
        salesLedgerId: i.salesLedgerId || null,
        description: i.description || null,
        position: ipos++,
      },
    })
  }
}

function snapshotOf(v: { voucherNumber: string; date: string; narration: string | null; grandTotalPaise: bigint | number }, rolled: ValidatedLines) {
  return {
    voucher_number: v.voucherNumber,
    date: v.date,
    narration: v.narration,
    grand_total_paise: toNum(v.grandTotalPaise),
    entries: rolled.entries.map((e) => ({ ledger_id: e.ledgerId, type: e.entryType, amount_paise: e.amountPaise })),
    items: rolled.items.map((i) => ({ stock_item_id: i.stockItemId, direction: i.direction, qty_milli: i.qtyMilli, rate_paise: i.ratePaise ?? 0 })),
  }
}

/**
 * Refuse to touch a voucher whose own financial year is closed. Altering
 * or cancelling it would rewrite figures already reported for that year.
 */
async function assertVoucherYearOpen(tx: Tx, financialYearId: string) {
  const fy = await tx.bookkeepingFinancialYear.findUnique({ where: { id: financialYearId } })
  if (fy?.closed) {
    throw ApiError.unprocessable('financial_year_closed', `Financial year ${fy.label} is closed. Reopen it to change this voucher.`)
  }
}

/**
 * A statement line matched to a voucher line must never stay "matched" to a line that no longer
 * counts. Release the matches of these entries: the statement line goes back to unmatched.
 */
async function releaseBankMatches(tx: Tx, entries: { id: string; bankStatementLineId: string | null }[]) {
  const linked = entries.filter((e) => e.bankStatementLineId)
  if (!linked.length) return
  await tx.bookkeepingVoucherEntry.updateMany({
    where: { id: { in: linked.map((e) => e.id) } },
    data: { bankStatementLineId: null, bankDate: null, reconciledAt: null, reconciledByUserId: null },
  })
  await tx.bookkeepingBankStatementLine.updateMany({
    where: { id: { in: linked.map((e) => e.bankStatementLineId!) } },
    data: { status: 'unmatched', matchedAt: null, matchedByUserId: null },
  })
}

/**
 * After an alter, carry each bank match over to the new line with the same ledger, side and amount;
 * a match with no such line left is released (its statement line goes back to unmatched).
 */
async function carryBankMatches(
  tx: Tx,
  voucherId: string,
  old: { ledgerId: string; entryType: string; amountPaise: unknown; bankStatementLineId: string | null; bankDate: string | null; reconciledAt: Date | null; reconciledByUserId: string | null }[],
) {
  const fresh = await tx.bookkeepingVoucherEntry.findMany({ where: { voucherId }, select: { id: true, ledgerId: true, entryType: true, amountPaise: true } })
  const used = new Set<string>()
  for (const m of old.filter((e) => e.bankStatementLineId)) {
    const twin = fresh.find((f) => !used.has(f.id) && f.ledgerId === m.ledgerId && f.entryType === m.entryType && toNum(f.amountPaise) === toNum(m.amountPaise as never))
    if (twin) {
      used.add(twin.id)
      await tx.bookkeepingVoucherEntry.update({
        where: { id: twin.id },
        data: { bankStatementLineId: m.bankStatementLineId, bankDate: m.bankDate, reconciledAt: m.reconciledAt, reconciledByUserId: m.reconciledByUserId },
      })
    } else {
      await tx.bookkeepingBankStatementLine.update({ where: { id: m.bankStatementLineId! }, data: { status: 'unmatched', matchedAt: null, matchedByUserId: null } })
    }
  }
}

/**
 * Alter a posted voucher. The old lines are replaced wholesale (a voucher
 * is its lines), the before/after pair is written to TallyVoucherRevision,
 * and `version` is bumped — so "altered transactions" is a query, not a
 * guess. Cancelled vouchers cannot be altered.
 */
export async function alterVoucher(
  companyId: string,
  voucherId: string,
  input: PostVoucherInput,
  actorUserId: string | null,
): Promise<PostedVoucher> {
  assertDate(input.date)
  return prisma.$transaction(async (tx) => {
    const existing = await tx.bookkeepingVoucher.findFirst({
      where: { id: voucherId, tallyCompanyId: companyId, ...alive },
      include: { entries: true, items: true, voucherType: true },
    })
    if (!existing) throw ApiError.notFound('No such voucher.')
    if (existing.status === 'cancelled') {
      throw ApiError.unprocessable('cancelled', 'A cancelled voucher cannot be altered. Restore it first.')
    }
    await assertVoucherYearOpen(tx, existing.financialYearId)
    await assertAfterBooksBegin(tx, companyId, input.date)
    const type = existing.voucherType
    const fy = await resolveFinancialYear(tx, companyId, input.date)
    const rolled = await validateAndRollUp(tx, companyId, type, input)
    // The same clash check as postVoucher; without it the unique index
    // answers with a 500.
    const nextNumber = input.voucherNumber?.trim() || existing.voucherNumber
    if (nextNumber !== existing.voucherNumber || fy.id !== existing.financialYearId) {
      const clash = await tx.bookkeepingVoucher.findFirst({
        where: { tallyCompanyId: companyId, voucherTypeId: existing.voucherTypeId, financialYearId: fy.id, voucherNumber: nextNumber, id: { not: voucherId } },
        select: { id: true },
      })
      if (clash) throw ApiError.conflict('duplicate_voucher_number', `Voucher number ${nextNumber} already exists for ${type.name} in ${fy.label}.`)
    }

    const before = {
      voucher_number: existing.voucherNumber,
      date: existing.date,
      narration: existing.narration,
      grand_total_paise: toNum(existing.grandTotalPaise),
      entries: existing.entries.map((e) => ({ ledger_id: e.ledgerId, type: e.entryType, amount_paise: toNum(e.amountPaise) })),
      items: existing.items.map((i) => ({ stock_item_id: i.stockItemId, direction: i.direction, qty_milli: i.qtyMilli, rate_paise: toNum(i.ratePaise) })),
    }

    await tx.bookkeepingBillAllocation.deleteMany({ where: { voucherId } })
    // Free the statement-line links before the lines go; they are carried to the new lines below.
    await tx.bookkeepingVoucherEntry.updateMany({ where: { voucherId }, data: { bankStatementLineId: null } })
    await tx.bookkeepingVoucherEntry.deleteMany({ where: { voucherId } })
    await tx.bookkeepingVoucherItem.deleteMany({ where: { voucherId } })

    const voucher = await tx.bookkeepingVoucher.update({
      where: { id: voucherId },
      data: {
        financialYearId: fy.id,
        date: input.date,
        voucherNumber: nextNumber,
        referenceNumber: input.referenceNumber?.trim() || null,
        referenceDate: input.referenceDate || null,
        narration: input.narration?.trim() || null,
        partyLedgerId: input.partyLedgerId || null,
        placeOfSupply: input.placeOfSupply || null,
        dueDate: input.dueDate || null,
        totalDebitPaise: rolled.totalDebit,
        totalCreditPaise: rolled.totalCredit,
        taxableValuePaise: rolled.taxable,
        cgstPaise: rolled.cgst,
        sgstPaise: rolled.sgst,
        igstPaise: rolled.igst,
        cessPaise: rolled.cess,
        roundOffPaise: input.roundOffPaise ?? 0,
        grandTotalPaise: rolled.grandTotal,
        modifiedByUserId: actorUserId,
        version: { increment: 1 },
      },
    })
    await writeLines(tx, companyId, voucher.id, voucher.date, rolled)
    await carryBankMatches(tx, voucher.id, existing.entries)
    await tx.bookkeepingVoucherRevision.create({
      data: {
        tallyCompanyId: companyId,
        voucherId,
        version: voucher.version,
        action: 'updated',
        beforeJson: JSON.stringify(before),
        afterJson: JSON.stringify(snapshotOf(voucher, rolled)),
        actorUserId,
      },
    })
    return { id: voucher.id, voucherNumber: voucher.voucherNumber, voucherTypeCode: voucher.voucherTypeCode, date: voucher.date }
  })
}

/**
 * Cancel a voucher. The row and its lines STAY — a cancelled voucher keeps
 * its number (so the series has no silent gap) and every report filters on
 * status === 'active'. This is the only way financial effect is removed.
 */
export async function cancelVoucher(
  companyId: string,
  voucherId: string,
  reason: string | null,
  actorUserId: string | null,
) {
  return prisma.$transaction(async (tx) => {
    const v = await tx.bookkeepingVoucher.findFirst({ where: { id: voucherId, tallyCompanyId: companyId, ...alive } })
    if (!v) throw ApiError.notFound('No such voucher.')
    if (v.status === 'cancelled') return v
    await assertVoucherYearOpen(tx, v.financialYearId)
    await releaseBankMatches(tx, await tx.bookkeepingVoucherEntry.findMany({ where: { voucherId }, select: { id: true, bankStatementLineId: true } }))
    const updated = await tx.bookkeepingVoucher.update({
      where: { id: voucherId },
      data: {
        status: 'cancelled',
        cancelledAt: new Date(),
        cancelledByUserId: actorUserId,
        cancelReason: reason?.trim() || null,
        version: { increment: 1 },
      },
    })
    await tx.bookkeepingVoucherRevision.create({
      data: {
        tallyCompanyId: companyId, voucherId, version: updated.version, action: 'cancelled',
        beforeJson: JSON.stringify({ status: 'active' }),
        afterJson: JSON.stringify({ status: 'cancelled', reason: reason ?? null }),
        actorUserId, note: reason ?? null,
      },
    })
    return updated
  })
}

/** Restore a cancelled voucher — the effect comes back, the history stays. */
export async function restoreVoucher(companyId: string, voucherId: string, actorUserId: string | null) {
  return prisma.$transaction(async (tx) => {
    const v = await tx.bookkeepingVoucher.findFirst({ where: { id: voucherId, tallyCompanyId: companyId, ...alive } })
    if (!v) throw ApiError.notFound('No such voucher.')
    if (v.status !== 'cancelled') return v
    const fy = await tx.bookkeepingFinancialYear.findUnique({ where: { id: v.financialYearId } })
    if (fy?.closed) throw ApiError.unprocessable('financial_year_closed', `Financial year ${fy.label} is closed.`)
    await assertAfterBooksBegin(tx, companyId, v.date)
    // A sync voucher replaced by a newer posting of the same entry: restoring it would count the entry twice.
    if (actorUserId !== 'auto-books' && v.createdByUserId === 'auto-books' && /posted again/i.test(v.cancelReason ?? '')) {
      throw ApiError.unprocessable('superseded', 'This voucher was replaced by a newer posting of the same Ledger entry, so restoring it would count the entry twice.')
    }
    const updated = await tx.bookkeepingVoucher.update({
      where: { id: voucherId },
      data: { status: 'active', cancelledAt: null, cancelledByUserId: null, cancelReason: null, version: { increment: 1 } },
    })
    await tx.bookkeepingVoucherRevision.create({
      data: {
        tallyCompanyId: companyId, voucherId, version: updated.version, action: 'restored',
        beforeJson: JSON.stringify({ status: 'cancelled' }), afterJson: JSON.stringify({ status: 'active' }), actorUserId,
      },
    })
    return updated
  })
}
