import { BILLS_JOIN } from '../lineSettlement'
import { and, deCapturePostings, eq, inArray, isNotNull, ne, transactions } from '@ledgerlens/db'
import { prisma, alive, currentCtx } from '../lib/prisma'
import { ApiError } from '../lib/http'
import type { Session } from '../lib/auth'
import { BookkeepingCompanyService } from './BookkeepingCompanyService'
import { BookkeepingBootstrapService } from './BookkeepingBootstrapService'
import { postVoucher } from '../engine/posting'
import { ledgerBalances, loadGroups, primaryAncestor, trialBalance } from '../engine/balances'
import { formatPaise } from '../engine/primitives'
import { assertOpeningStockEditable } from './BookkeepingInventoryService'
import { entryNums, itemNums, ledgerNums, voucherNums } from '../engine/paise'
import { numify, toNum } from '../lib/money'
import { CUSTOMER_GROUP, INCOME_GROUP, paidBy, withCustomerGroups, type EvidenceLine } from '../importPartyEvidence'

/**
 * BookkeepingDataService — import, export, backup and restore.
 *
 * IMPORT IS TWO-PHASE. Phase 1 validates every row and reports what would
 * happen; phase 2 commits, in one transaction per entity type. A file with
 * a bad row imports NOTHING unless the caller explicitly asks to skip the
 * invalid rows — so a failed import can never leave the books half-written.
 *
 * RESTORE never silently overwrites: it creates a new company unless the
 * caller passes an explicit confirmation to replace an existing one.
 */

export type ImportEntity = 'groups' | 'ledgers' | 'stock_items' | 'vouchers' | 'opening_balances'

export interface ImportIssue { row: number; field?: string; message: string; severity: 'error' | 'warning' }
export interface ImportPreview {
  entity: ImportEntity
  total_rows: number
  valid_rows: number
  invalid_rows: number
  duplicate_rows: number
  issues: ImportIssue[]
  sample: unknown[]
}

const GSTIN_RE = /^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/
const PAN_RE = /^[A-Z]{5}\d{4}[A-Z]$/
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/**
 * A voucher's identity for import: type, date, amount and its reference (UTR / cheque no.), else its narration.
 * Re-importing the same file, or a later export that still holds last month's entries, then skips what is already in
 * the books instead of posting it twice.
 */
const voucherKey = (type: string, date: string, paise: number, ref: string | null | undefined, narration: string | null | undefined) => {
  // A UTR written only in the narration ("UTR 669063389865") counts as the reference too.
  const utr = /(?<!\d)\d{12}(?!\d)/.exec(narration ?? '')?.[0]
  return [type, date, paise, (ref ?? '').trim().toUpperCase() || utr || `N:${(narration ?? '').trim().toLowerCase()}`].join('|')
}

/** `dates`: only vouchers on these days (a voucher's key starts with its date, so no other can match). */
async function existingVoucherKeys(companyId: string, dates?: Iterable<unknown>): Promise<Set<string>> {
  const days = dates ? [...new Set([...dates].map((d) => String(d ?? '')))] : null
  if (days && !days.length) return new Set()
  const rows = await prisma.bookkeepingVoucher.findMany({
    where: { tallyCompanyId: companyId, status: 'active', ...(days ? { date: { in: days } } : {}), ...alive },
    select: { voucherTypeCode: true, date: true, totalDebitPaise: true, referenceNumber: true, narration: true },
  })
  return new Set(rows.map((v) => voucherKey(v.voucherTypeCode, v.date, toNum(v.totalDebitPaise), v.referenceNumber, v.narration)))
}

/** The import key of a group of voucher lines (rows sharing a voucher_key). */
function importedKey(lines: Record<string, unknown>[]): string {
  const head = lines[0]!
  const dr = lines.filter((l) => String(l.dr_cr ?? '').toLowerCase() === 'dr').reduce((t, l) => t + Math.round(Number(l.amount) * 100), 0)
  const type = String(head.voucher_type ?? '').trim().toLowerCase().replace(/\s+/g, '_')
  return voucherKey(type, String(head.date ?? ''), dr, head.reference ? String(head.reference) : null, head.narration ? String(head.narration) : null)
}

/**
 * The active voucher already in the books that these import lines (one voucher_key) would duplicate, or null.
 * Same identity the import uses to skip it.
 */
export async function findImportedVoucher(companyId: string, lines: Record<string, unknown>[], exclude: ReadonlySet<string> = new Set()): Promise<string | null> {
  const want = importedKey(lines)
  const rows = await prisma.bookkeepingVoucher.findMany({
    where: { tallyCompanyId: companyId, status: 'active', date: String(lines[0]?.date ?? ''), ...alive },
    select: { id: true, voucherTypeCode: true, date: true, totalDebitPaise: true, referenceNumber: true, narration: true },
  })
  const hit = rows.find((v) => !exclude.has(v.id) && voucherKey(v.voucherTypeCode, v.date, toNum(v.totalDebitPaise), v.referenceNumber, v.narration) === want)
  return hit?.id ?? null
}

/**
 * Optional bill-wise columns on a voucher import line (bill_ref + bill_method new / against / advance): the bill
 * allocation for outstandings and ageing. 'against' settles only what is pending on that bill of that ledger — the
 * rest stays on account; a bill that is not in the books is not guessed at (the line stays on account).
 */
async function billAllocationOf(companyId: string, ledgerId: string, l: Record<string, unknown>, amountPaise: number): Promise<{ billRef: string; method: string; amountPaise: number }[] | undefined> {
  const billRef = String(l.bill_ref ?? '').trim()
  const method = String(l.bill_method ?? '').trim()
  if (!billRef || !['new', 'against', 'advance'].includes(method)) return undefined
  if (method === 'new') return withAdvances(companyId, ledgerId, billRef, amountPaise)
  if (method !== 'against') return [{ billRef, method, amountPaise }]
  // One payment of several invoices: each is settled for what is pending on it, in the order given.
  if (billRef.includes(BILLS_JOIN)) {
    const out: { billRef: string; method: string; amountPaise: number }[] = []
    let left = amountPaise
    for (const ref of new Set(billRef.split(BILLS_JOIN))) {
      const one: { billRef: string; method: string; amountPaise: number }[] | undefined = left > 0 ? await billAllocationOf(companyId, ledgerId, { bill_ref: ref, bill_method: 'against' }, left) : undefined
      if (one) { out.push(...one); left -= one[0]!.amountPaise }
    }
    return out.length ? out : undefined
  }
  const prior = await prisma.bookkeepingBillAllocation.findMany({
    where: { tallyCompanyId: companyId, ledgerId, billRef, voucher: { status: 'active', ...alive } },
    select: { method: true, amountPaise: true },
  })
  const billed = prior.filter((x) => x.method === 'new').reduce((n, x) => n + toNum(x.amountPaise), 0)
  const settled = prior.filter((x) => x.method === 'against').reduce((n, x) => n + toNum(x.amountPaise), 0)
  const pending = billed - settled
  if (pending <= 0) return undefined
  return [{ billRef, method, amountPaise: Math.min(amountPaise, pending) }]
}

/**
 * A new invoice for a party that has paid / been paid an advance: the open advance is adjusted against the invoice
 * first (oldest first), as Tally's "Agst Ref" does, and only the rest stays open as the new bill.
 */
async function withAdvances(companyId: string, ledgerId: string, billRef: string, amountPaise: number) {
  const rows = await prisma.bookkeepingBillAllocation.findMany({
    where: { tallyCompanyId: companyId, ledgerId, voucher: { status: 'active', ...alive } },
    select: { billRef: true, method: true, amountPaise: true, date: true },
  })
  const advanceRefs = [...new Set(rows.filter((r) => r.method === 'advance').map((r) => r.billRef))]
  const billed = new Set(rows.filter((r) => r.method === 'new').map((r) => r.billRef))
  const out: { billRef: string; method: string; amountPaise: number }[] = []
  let rest = amountPaise
  const firstDate = (ref: string) => rows.filter((r) => r.billRef === ref && r.method === 'advance').map((r) => r.date).sort()[0] ?? ''
  for (const ref of advanceRefs.filter((r) => !billed.has(r)).sort((a, b) => firstDate(a).localeCompare(firstDate(b)))) {
    if (rest <= 0) break
    const paid = rows.filter((r) => r.billRef === ref && r.method === 'advance').reduce((n, r) => n + toNum(r.amountPaise), 0)
    const used = rows.filter((r) => r.billRef === ref && r.method === 'against').reduce((n, r) => n + toNum(r.amountPaise), 0)
    const open = paid - used
    if (open <= 0) continue
    const take = Math.min(open, rest)
    out.push({ billRef: ref, method: 'against', amountPaise: take })
    rest -= take
  }
  if (rest > 0) out.push({ billRef, method: 'new', amountPaise: rest })
  return out
}

/** Of these vouchers, the payments from Kanakku that name another invoice: that one is what they pay. */
async function namesOtherBill(voucherIds: string[], billRef: string): Promise<Set<string>> {
  const rows = await currentCtx().tx.select({ id: deCapturePostings.voucherId }).from(deCapturePostings).innerJoin(transactions, eq(transactions.id, deCapturePostings.transactionId))
    .where(and(inArray(deCapturePostings.voucherId, voucherIds), eq(transactions.source, 'kanakku'), isNotNull(transactions.billNo), ne(transactions.billNo, billRef)))
  return new Set(rows.flatMap((r) => r.id ?? []))
}

/**
 * A payment that came before its invoice sat "on account" on the party. When the invoice's new bill is posted, that
 * unallocated money settles it: each earlier payment line of the party (oldest first) gets an "against <bill>"
 * allocation for what it still has free, up to the bill's pending amount. Only bill-wise allocations are added (the
 * payment's amounts, date and ledgers never change) and each change is written to the payment voucher's history.
 */
export async function settleFromOnAccount(companyId: string, invoiceVoucherId: string, actorUserId: string | null) {
  await prisma.$transaction(async (tx) => {
    const fresh = await tx.bookkeepingBillAllocation.findMany({ where: { voucherId: invoiceVoucherId, method: 'new' }, select: { ledgerId: true, billRef: true, amountPaise: true, voucherEntryId: true } })
    for (const bill of fresh) {
      const billEntry = await tx.bookkeepingVoucherEntry.findFirst({ where: { id: bill.voucherEntryId! }, select: { entryType: true } })
      if (!billEntry) continue
      const paySide = billEntry.entryType === 'dr' ? 'cr' : 'dr'
      const all = await tx.bookkeepingBillAllocation.findMany({ where: { tallyCompanyId: companyId, ledgerId: bill.ledgerId, billRef: bill.billRef, voucher: { status: 'active', ...alive } }, select: { method: true, amountPaise: true } })
      let pending = all.filter((a) => a.method === 'new').reduce((n, a) => n + toNum(a.amountPaise), 0) - all.filter((a) => a.method === 'against').reduce((n, a) => n + toNum(a.amountPaise), 0)
      if (pending <= 0) continue
      const lines = await tx.bookkeepingVoucherEntry.findMany({
        where: { ledgerId: bill.ledgerId, entryType: paySide, voucherId: { not: invoiceVoucherId }, voucher: { tallyCompanyId: companyId, status: 'active', ...alive } },
        select: { id: true, voucherId: true, amountPaise: true, voucher: { select: { date: true, version: true } } },
      })
      lines.sort((a, b) => a.voucher.date.localeCompare(b.voucher.date))
      const others = lines.length ? await namesOtherBill(lines.map((l) => l.voucherId), bill.billRef) : new Set<string>()
      for (const l of lines) {
        if (pending <= 0) break
        if (others.has(l.voucherId)) continue
        const allocs = await tx.bookkeepingBillAllocation.findMany({ where: { voucherEntryId: l.id }, select: { id: true, method: true, amountPaise: true } })
        const tied = allocs.filter((a) => a.method !== 'on_account').reduce((n, a) => n + toNum(a.amountPaise), 0)
        const free = toNum(l.amountPaise) - tied
        if (free <= 0) continue
        const take = Math.min(free, pending)
        // An explicit "on account" allocation shrinks by what is now settled against the bill.
        let shrink = take
        for (const a of allocs.filter((x) => x.method === 'on_account')) {
          if (shrink <= 0) break
          const cut = Math.min(shrink, toNum(a.amountPaise))
          if (cut === toNum(a.amountPaise)) await tx.bookkeepingBillAllocation.delete({ where: { id: a.id } })
          else await tx.bookkeepingBillAllocation.update({ where: { id: a.id }, data: { amountPaise: toNum(a.amountPaise) - cut } })
          shrink -= cut
        }
        await tx.bookkeepingBillAllocation.create({ data: { tallyCompanyId: companyId, voucherId: l.voucherId, voucherEntryId: l.id, ledgerId: bill.ledgerId, billRef: bill.billRef, method: 'against', amountPaise: take, dueDate: null, date: l.voucher.date } })
        await tx.bookkeepingVoucherRevision.create({ data: {
          tallyCompanyId: companyId, voucherId: l.voucherId, version: l.voucher.version, action: 'bill_allocated',
          beforeJson: JSON.stringify({ on_account_paise: free }), afterJson: JSON.stringify({ against: bill.billRef, amount_paise: take }),
          actorUserId, note: `Paid before the invoice: ${(take / 100).toFixed(2)} now settles bill ${bill.billRef}`,
        } })
        pending -= take
      }
    }
  })
}

/** What a voucher preview read from Books, for the commit that is given that same preview (see `preview` below). */
type VoucherLedger = { id: string; name: string; groupId: string; gstin: string | null }
const readFor = new WeakMap<ImportPreview, { ledgers: VoucherLedger[]; keys: Set<string> }>()
const ledgersForVouchers = (companyId: string) =>
  prisma.bookkeepingLedger.findMany({ where: { tallyCompanyId: companyId, ...alive }, select: { id: true, name: true, groupId: true, gstin: true, group: { select: { name: true } } } })

export const BookkeepingDataService = {
  /** Phase 1 — validate without writing anything. */
  async validateImport(session: Session, companyId: string, entity: ImportEntity, given: Record<string, unknown>[], opts: { voucherLines?: EvidenceLine[] } = {}): Promise<ImportPreview> {
    await BookkeepingCompanyService.requireOwned(session, companyId)
    const { rows, moved } = entity === 'ledgers' ? withCustomerGroups(given, opts.voucherLines) : { rows: given, moved: new Set<number>() }
    const issues: ImportIssue[] = []
    let duplicates = 0
    const invalid = new Set<number>()

    const err = (row: number, message: string, field?: string) => { issues.push({ row, message, field, severity: 'error' }); invalid.add(row) }
    const warn = (row: number, message: string, field?: string) => issues.push({ row, message, field, severity: 'warning' })

    if (entity === 'groups' || entity === 'ledgers' || entity === 'stock_items') {
      const existingNames = new Set(
        entity === 'groups'
          ? (await prisma.bookkeepingGroup.findMany({ where: { tallyCompanyId: companyId, ...alive }, select: { name: true } })).map((r) => r.name.toLowerCase())
          : entity === 'ledgers'
            ? (await prisma.bookkeepingLedger.findMany({ where: { tallyCompanyId: companyId, ...alive }, select: { name: true } })).map((r) => r.name.toLowerCase())
            : (await prisma.bookkeepingStockItem.findMany({ where: { tallyCompanyId: companyId, ...alive }, select: { name: true } })).map((r) => r.name.toLowerCase()),
      )
      const seen = new Set<string>()
      const groupNames = new Map(
        (await prisma.bookkeepingGroup.findMany({ where: { tallyCompanyId: companyId, ...alive }, select: { id: true, name: true } }))
          .map((g) => [g.name.toLowerCase(), g.id]),
      )
      rows.forEach((r, i) => {
        const n = String(r.name ?? '').trim()
        if (!n) { err(i, 'Name is required.', 'name'); return }
        const key = n.toLowerCase()
        if (existingNames.has(key) || seen.has(key)) { duplicates++; warn(i, `"${n}" already exists — it will be skipped.`, 'name') }
        else if (moved.has(i)) warn(i, `"${n}" paid you (its receipts say "received from ${n}"), so it goes under ${CUSTOMER_GROUP} as a customer, not ${INCOME_GROUP}.`, 'under')
        seen.add(key)
        if (entity === 'ledgers') {
          const under = String(r.under ?? r.group ?? '').trim()
          if (!under) err(i, 'Under-group is required.', 'under')
          else if (!groupNames.has(under.toLowerCase())) err(i, `No group named "${under}" in this company.`, 'under')
          const gstin = String(r.gstin ?? '').trim()
          if (gstin && !GSTIN_RE.test(gstin)) err(i, `"${gstin}" is not a valid GSTIN.`, 'gstin')
          const pan = String(r.pan ?? '').trim()
          if (pan && !PAN_RE.test(pan)) err(i, `"${pan}" is not a valid PAN.`, 'pan')
          const ob = r.opening_balance
          if (ob !== undefined && ob !== '' && !Number.isFinite(Number(ob))) err(i, 'Opening balance is not a number.', 'opening_balance')
          const dc = String(r.dr_cr ?? 'dr').toLowerCase()
          if (!['dr', 'cr'].includes(dc)) err(i, 'Dr/Cr must be dr or cr.', 'dr_cr')
        }
        if (entity === 'groups') {
          const nature = String(r.nature ?? '').trim().toLowerCase()
          const parent = String(r.under ?? r.parent ?? '').trim()
          if (!parent && !['assets', 'liabilities', 'income', 'expenses'].includes(nature)) {
            err(i, 'Either an under-group or a nature (assets/liabilities/income/expenses) is required.', 'nature')
          }
          if (parent && !groupNames.has(parent.toLowerCase())) err(i, `No group named "${parent}".`, 'under')
        }
        if (entity === 'stock_items') {
          const rate = r.gst_rate_pct
          if (rate !== undefined && rate !== '' && !Number.isFinite(Number(rate))) err(i, 'GST rate is not a number.', 'gst_rate_pct')
          if (!r.hsn_code) warn(i, 'No HSN/SAC — GST returns will flag this item.', 'hsn_code')
        }
      })
    }

    if (entity === 'opening_balances') {
      const ledgers = new Map(
        (await prisma.bookkeepingLedger.findMany({ where: { tallyCompanyId: companyId, ...alive }, select: { id: true, name: true } }))
          .map((l) => [l.name.toLowerCase(), l.id]),
      )
      rows.forEach((r, i) => {
        const name = String(r.ledger ?? r.name ?? '').trim()
        if (!name) { err(i, 'Ledger name is required.', 'ledger'); return }
        if (!ledgers.has(name.toLowerCase())) err(i, `No ledger named "${name}".`, 'ledger')
        if (!Number.isFinite(Number(r.amount))) err(i, 'Amount is not a number.', 'amount')
        if (!['dr', 'cr'].includes(String(r.dr_cr ?? '').toLowerCase())) err(i, 'Dr/Cr must be dr or cr.', 'dr_cr')
      })
    }

    let read: { ledgers: VoucherLedger[]; keys: Set<string> } | null = null
    if (entity === 'vouchers') {
      const ledgerRows = await ledgersForVouchers(companyId)
      const ledgers = new Map(ledgerRows.map((l) => [l.name.toLowerCase(), l.group.name]))
      const types = new Set((await prisma.bookkeepingVoucherType.findMany({ where: { tallyCompanyId: companyId, ...alive }, select: { code: true } })).map((t) => t.code))
      // A voucher import row is one LINE; rows sharing a voucher_key form one voucher.
      const byKey = new Map<string, { rows: number[]; dr: number; cr: number }>()
      rows.forEach((r, i) => {
        const key = String(r.voucher_key ?? r.voucher_number ?? '').trim()
        if (!key) { err(i, 'voucher_key (or voucher_number) is required so lines can be grouped into vouchers.', 'voucher_key'); return }
        const date = String(r.date ?? '')
        if (!DATE_RE.test(date)) err(i, 'Date must be YYYY-MM-DD.', 'date')
        const type = String(r.voucher_type ?? '').trim().toLowerCase().replace(/\s+/g, '_')
        if (!types.has(type)) err(i, `Unknown voucher type "${r.voucher_type}".`, 'voucher_type')
        const ledger = String(r.ledger ?? '').trim()
        if (!ledgers.has(ledger.toLowerCase())) err(i, `No ledger named "${ledger}".`, 'ledger')
        else if (opts.voucherLines && type === 'receipt' && String(r.dr_cr ?? '').toLowerCase() === 'cr' && ledgers.get(ledger.toLowerCase()) === INCOME_GROUP && paidBy(ledger, r.narration)) {
          warn(i, `"${ledger}" is under ${INCOME_GROUP}, so this money counts as income. If it is a customer, change the ledger's group to ${CUSTOMER_GROUP} first.`, 'ledger')
        }
        const amount = Number(r.amount)
        if (!Number.isFinite(amount) || amount <= 0) err(i, 'Amount must be a positive number.', 'amount')
        const dc = String(r.dr_cr ?? '').toLowerCase()
        if (!['dr', 'cr'].includes(dc)) err(i, 'Dr/Cr must be dr or cr.', 'dr_cr')
        if (!byKey.has(key)) byKey.set(key, { rows: [], dr: 0, cr: 0 })
        const g = byKey.get(key)!
        g.rows.push(i)
        if (dc === 'dr') g.dr += Math.round(amount * 100)
        else if (dc === 'cr') g.cr += Math.round(amount * 100)
      })
      const inBooks = await existingVoucherKeys(companyId, rows.map((r) => r.date))
      read = { ledgers: ledgerRows, keys: inBooks }
      for (const [, g] of byKey) {
        if (inBooks.has(importedKey(g.rows.map((i) => rows[i]!)))) {
          duplicates += g.rows.length
          for (const row of g.rows) warn(row, 'This voucher is already in the books — it will be skipped.')
        }
      }
      for (const [key, g] of byKey) {
        if (g.dr !== g.cr) {
          for (const row of g.rows) err(row, `Voucher "${key}" is out of balance: Dr ${formatPaise(g.dr)} vs Cr ${formatPaise(g.cr)}.`)
        }
      }
    }

    const preview: ImportPreview = {
      entity,
      total_rows: rows.length,
      valid_rows: rows.length - invalid.size,
      invalid_rows: invalid.size,
      duplicate_rows: duplicates,
      issues: issues.slice(0, 500),
      sample: rows.slice(0, 5),
    }
    if (read) readFor.set(preview, read)
    return preview
  },

  /** Phase 2 — commit. Refuses outright if anything is invalid, unless skip_invalid. */
  /**
   * `ensured`: the caller ran BookkeepingBootstrapService.ensure for this company already. `preview`: the caller's own
   * validateImport of these same rows, in this same transaction with nothing written since (bulk posting skips doing it twice).
   */
  async commitImport(session: Session, companyId: string, entity: ImportEntity, given: Record<string, unknown>[], opts: { skipInvalid?: boolean; voucherLines?: EvidenceLine[]; ensured?: boolean; preview?: ImportPreview } = {}) {
    await BookkeepingCompanyService.requireOwned(session, companyId)
    if (!opts.ensured) await BookkeepingBootstrapService.ensure(companyId)
    const { rows } = entity === 'ledgers' ? withCustomerGroups(given, opts.voucherLines) : { rows: given }
    const preview = opts.preview ?? await BookkeepingDataService.validateImport(session, companyId, entity, rows)
    if (preview.invalid_rows > 0 && !opts.skipInvalid) {
      throw ApiError.unprocessable('invalid_rows', `${preview.invalid_rows} of ${preview.total_rows} rows are invalid. Fix them, or re-run with skip_invalid.`, preview.issues.slice(0, 50))
    }
    const badRows = new Set(preview.issues.filter((i) => i.severity === 'error').map((i) => i.row))
    const usable = rows.filter((_, i) => !badRows.has(i))

    if (entity === 'groups') {
      const groups = new Map((await prisma.bookkeepingGroup.findMany({ where: { tallyCompanyId: companyId, ...alive }, select: { id: true, name: true, nature: true, affectsPL: true } })).map((g) => [g.name.toLowerCase(), g]))
      let created = 0, skipped = 0
      for (const r of usable) {
        const name = String(r.name).trim()
        if (groups.has(name.toLowerCase())) { skipped++; continue }
        const parentName = String(r.under ?? r.parent ?? '').trim()
        const parent = parentName ? groups.get(parentName.toLowerCase()) : undefined
        const row = await prisma.bookkeepingGroup.create({
          data: {
            tallyCompanyId: companyId, name,
            parentGroupId: parent?.id ?? null,
            nature: parent?.nature ?? String(r.nature ?? 'assets').toLowerCase(),
            affectsPL: parent?.affectsPL ?? Boolean(r.affects_pl),
          },
        })
        groups.set(name.toLowerCase(), { id: row.id, name: row.name, nature: row.nature, affectsPL: row.affectsPL })
        created++
      }
      return { entity, created, skipped }
    }

    if (entity === 'ledgers') {
      const groups = new Map((await prisma.bookkeepingGroup.findMany({ where: { tallyCompanyId: companyId, ...alive }, select: { id: true, name: true } })).map((g) => [g.name.toLowerCase(), g.id]))
      const have = await prisma.bookkeepingLedger.findMany({ where: { tallyCompanyId: companyId, ...alive }, select: { id: true, name: true, gstin: true } })
      const existing = new Set(have.map((l) => l.name.toLowerCase()))
      let created = 0, skipped = 0
      for (const r of usable) {
        const name = String(r.name).trim()
        if (existing.has(name.toLowerCase())) {
          // A GSTIN printed on a later invoice fills an empty one; a GSTIN a person typed is never replaced.
          const l = have.find((x) => x.name.toLowerCase() === name.toLowerCase())
          const g = String(r.gstin ?? '').trim().toUpperCase()
          if (l && !l.gstin && GSTIN_RE.test(g)) await prisma.bookkeepingLedger.update({ where: { id: l.id }, data: { gstin: g } })
          skipped++
          continue
        }
        const groupId = groups.get(String(r.under ?? r.group).trim().toLowerCase())!
        await prisma.bookkeepingLedger.create({
          data: {
            tallyCompanyId: companyId, name, groupId,
            openingBalancePaise: Math.round(Number(r.opening_balance ?? 0) * 100),
            openingBalanceType: String(r.dr_cr ?? 'dr').toLowerCase(),
            gstin: r.gstin ? String(r.gstin).trim() : null,
            pan: r.pan ? String(r.pan).trim() : null,
            state: r.state ? String(r.state).trim() : null,
            address: r.address ? String(r.address).trim() : null,
            contact: r.contact ? String(r.contact).trim() : null,
            creditPeriodDays: r.credit_period_days ? Number(r.credit_period_days) : null,
          },
        })
        existing.add(name.toLowerCase())
        created++
      }
      return { entity, created, skipped }
    }

    if (entity === 'stock_items') {
      const existing = new Set((await prisma.bookkeepingStockItem.findMany({ where: { tallyCompanyId: companyId, ...alive }, select: { name: true } })).map((l) => l.name.toLowerCase()))
      const units = new Map((await prisma.bookkeepingUnit.findMany({ where: { tallyCompanyId: companyId, ...alive }, select: { id: true, name: true } })).map((u) => [u.name.toLowerCase(), u.id]))
      if (usable.some((r) => !existing.has(String(r.name).trim().toLowerCase()) && Math.round(Number(r.opening_qty ?? 0) * 1000))) {
        await assertOpeningStockEditable(companyId)
      }
      let created = 0, skipped = 0
      for (const r of usable) {
        const name = String(r.name).trim()
        if (existing.has(name.toLowerCase())) { skipped++; continue }
        const item = await prisma.bookkeepingStockItem.create({
          data: {
            tallyCompanyId: companyId, name,
            unitId: units.get(String(r.unit ?? 'Nos').toLowerCase()) ?? null,
            hsnCode: r.hsn_code ? String(r.hsn_code).trim() : null,
            gstRateBp: Math.round(Number(r.gst_rate_pct ?? 0) * 100),
            standardCostPaise: Math.round(Number(r.standard_cost ?? 0) * 100),
            standardPricePaise: Math.round(Number(r.standard_price ?? 0) * 100),
            reorderLevelMilli: Math.round(Number(r.reorder_level ?? 0) * 1000),
          },
        })
        const openQty = Math.round(Number(r.opening_qty ?? 0) * 1000)
        if (openQty) {
          const rate = Math.round(Number(r.opening_rate ?? 0) * 100)
          await prisma.bookkeepingStockOpening.create({
            data: { tallyCompanyId: companyId, stockItemId: item.id, qtyMilli: openQty, ratePaise: rate, valuePaise: Math.round((openQty * rate) / 1000) },
          })
        }
        existing.add(name.toLowerCase())
        created++
      }
      return { entity, created, skipped }
    }

    if (entity === 'opening_balances') {
      const all = await prisma.bookkeepingLedger.findMany({ where: { tallyCompanyId: companyId, ...alive }, select: { id: true, name: true, openingBalancePaise: true, openingBalanceType: true } })
      const ledgers = new Map(all.map((l) => [l.name.toLowerCase(), l]))
      const planned = usable.map((r) => ({
        ledger: ledgers.get(String(r.ledger ?? r.name).trim().toLowerCase())!,
        paise: Math.round(Number(r.amount) * 100),
        type: String(r.dr_cr).toLowerCase(),
      }))
      // Openings feed every report of a closed year — same rule as a ledger edit.
      const changed = planned.filter((p) => p.paise !== toNum(p.ledger.openingBalancePaise) || p.type !== p.ledger.openingBalanceType)
      if (changed.length) {
        const closed = await prisma.bookkeepingFinancialYear.findFirst({ where: { tallyCompanyId: companyId, closed: true }, select: { label: true } })
        if (closed) {
          throw ApiError.unprocessable(
            'financial_year_closed',
            `Financial year ${closed.label} is closed, so opening balances cannot change now — reopen the year first.`,
            { ledgers: changed.slice(0, 50).map((p) => p.ledger.name) },
          )
        }
      }
      let updated = 0
      for (const p of planned) {
        await prisma.bookkeepingLedger.update({
          where: { id: p.ledger.id },
          data: { openingBalancePaise: p.paise, openingBalanceType: p.type },
        })
        updated++
      }
      return { entity, updated }
    }

    // vouchers — group the lines by voucher_key and post each through the engine
    const read = opts.preview ? readFor.get(opts.preview) : undefined
    const ledgerRows: VoucherLedger[] = read?.ledgers ?? await ledgersForVouchers(companyId)
    const ledgers = new Map(ledgerRows.map((l) => [l.name.toLowerCase(), l.id]))
    // The voucher's party: an explicit `party` column, else its line under Sundry Debtors / Creditors (as Tally does).
    const groupTree = await loadGroups(companyId)
    const partyLedgers = new Set(ledgerRows
      .filter((l) => ['Sundry Debtors', 'Sundry Creditors'].includes(primaryAncestor(groupTree, l.groupId)?.name ?? ''))
      .map((l) => l.id))
    const partyOf = (lines: Record<string, unknown>[]): string | null => {
      const named = String(lines[0].party ?? '').trim().toLowerCase()
      if (named && ledgers.has(named)) return ledgers.get(named)!
      const ids = [...new Set(lines.map((l) => ledgers.get(String(l.ledger).trim().toLowerCase())!).filter((id) => partyLedgers.has(id)))]
      return ids.length === 1 ? ids[0] : null
    }
    // Place of supply (a state code): a printed / given one, else what the GST law defaults to from printed facts —
    // the party's GSTIN state for an outward invoice, or the company's own state when the tax is CGST + SGST (intra-state).
    // IGST with no party GSTIN leaves it unset: the state cannot be told, so GSTR-1 lists the exception.
    const company = await prisma.bookkeepingCompany.findFirst({ where: { id: companyId }, select: { gstin: true } })
    const gstinById = new Map(ledgerRows.map((l) => [l.id, l.gstin]))
    const placeOf = (head: Record<string, unknown>, lines: Record<string, unknown>[]): string | null => {
      const given = String(head.place_of_supply ?? '').trim()
      if (given) return given
      const type = String(head.voucher_type).trim().toLowerCase().replace(/\s+/g, '_')
      if (!['sales', 'credit_note', 'purchase', 'debit_note'].includes(type)) return null
      const outward = type === 'sales' || type === 'credit_note'
      const party = partyOf(lines)
      const partyState = party ? (gstinById.get(party) ?? '').slice(0, 2) : ''
      const own = (company?.gstin ?? '').slice(0, 2)
      const names = lines.map((l) => String(l.ledger).trim().toLowerCase())
      const igst = names.some((n) => n.includes('igst'))
      const local = names.some((n) => n.includes('cgst') || n.includes('sgst'))
      if (outward && /^\d{2}$/.test(partyState)) return partyState
      if (local && !igst && /^\d{2}$/.test(own)) return own
      return null
    }
    const groupsByKey = new Map<string, Record<string, unknown>[]>()
    for (const r of usable) {
      const key = String(r.voucher_key ?? r.voucher_number ?? '').trim()
      if (!groupsByKey.has(key)) groupsByKey.set(key, [])
      groupsByKey.get(key)!.push(r)
    }
    let posted = 0
    let skipped = 0
    const failures: { voucher_key: string; message: string }[] = []
    /** voucher_key → the voucher posted for it (the Ledger → Books sync links each entry to its voucher). */
    const voucherIds: Record<string, string> = {}
    const inBooks = new Set(read?.keys ?? await existingVoucherKeys(companyId, usable.map((r) => r.date)))
    for (const [key, lines] of groupsByKey) {
      const head = lines[0]
      const ik = importedKey(lines)
      if (inBooks.has(ik)) { skipped++; continue }
      inBooks.add(ik)
      try {
        const v = await postVoucher(companyId, {
          voucherTypeCode: String(head.voucher_type).trim().toLowerCase().replace(/\s+/g, '_'),
          date: String(head.date),
          voucherNumber: head.voucher_number ? String(head.voucher_number) : undefined,
          narration: head.narration ? String(head.narration) : null,
          referenceNumber: head.reference ? String(head.reference) : null,
          partyLedgerId: partyOf(lines),
          placeOfSupply: placeOf(head, lines),
          entries: await Promise.all(lines.map(async (l) => {
            const ledgerId = ledgers.get(String(l.ledger).trim().toLowerCase())!
            const amountPaise = Math.round(Number(l.amount) * 100)
            return { ledgerId, entryType: String(l.dr_cr).toLowerCase() as 'dr' | 'cr', amountPaise, billAllocations: await billAllocationOf(companyId, ledgerId, l, amountPaise) }
          })),
        }, session.userId)
        voucherIds[key] = v.id
        if (lines.some((l) => String(l.bill_method ?? '').trim() === 'new')) await settleFromOnAccount(companyId, v.id, session.userId)
        posted++
      } catch (e) {
        failures.push({ voucher_key: key, message: e instanceof Error ? e.message : 'Unknown error' })
      }
    }
    return { entity, posted, skipped_existing: skipped, failed: failures.length, failures: failures.slice(0, 50), voucher_ids: voucherIds }
  },

  // ── Export ─────────────────────────────────────────────────────────

  /** A company's masters and vouchers as JSON — also the backup payload. */
  async exportJson(session: Session, companyId: string, opts: { includeVouchers?: boolean } = {}) {
    const company = await BookkeepingCompanyService.requireOwned(session, companyId)
    const [financialYears, groups, ledgers, voucherTypes, stockItems, units, godowns, openings, taxRates, settings] = await Promise.all([
      prisma.bookkeepingFinancialYear.findMany({ where: { tallyCompanyId: companyId } }),
      prisma.bookkeepingGroup.findMany({ where: { tallyCompanyId: companyId, ...alive } }),
      prisma.bookkeepingLedger.findMany({ where: { tallyCompanyId: companyId, ...alive } }),
      prisma.bookkeepingVoucherType.findMany({ where: { tallyCompanyId: companyId, ...alive } }),
      prisma.bookkeepingStockItem.findMany({ where: { tallyCompanyId: companyId, ...alive } }),
      prisma.bookkeepingUnit.findMany({ where: { tallyCompanyId: companyId, ...alive } }),
      prisma.bookkeepingGodown.findMany({ where: { tallyCompanyId: companyId, ...alive } }),
      prisma.bookkeepingStockOpening.findMany({ where: { tallyCompanyId: companyId } }),
      prisma.bookkeepingTaxRate.findMany({ where: { tallyCompanyId: companyId, ...alive } }),
      prisma.bookkeepingSetting.findMany({ where: { tallyCompanyId: companyId } }),
    ])
    const voucherRows = opts.includeVouchers === false ? [] : await prisma.bookkeepingVoucher.findMany({
      where: { tallyCompanyId: companyId, ...alive },
      include: { entries: { include: { allocations: true } }, items: true },
      orderBy: { date: 'asc' },
    })
    // Paise as plain JSON numbers — the backup format predates the BigInt columns.
    const vouchers = voucherRows.map((v) => ({
      ...voucherNums(v),
      entries: v.entries.map((e) => ({ ...entryNums(e), allocations: e.allocations.map((a) => numify(a, 'amountPaise')) })),
      items: v.items.map(itemNums),
    }))
    return {
      format: 'auditos.tally.company.v1',
      exported_at: new Date().toISOString(),
      company,
      financial_years: financialYears,
      groups, ledgers: ledgers.map(ledgerNums), voucher_types: voucherTypes,
      stock_items: stockItems.map((s) => numify(s, 'standardCostPaise', 'standardPricePaise')), units, godowns,
      stock_openings: openings.map((o) => numify(o, 'ratePaise', 'valuePaise')),
      tax_rates: taxRates.map((t) => numify(t, 'thresholdPaise')), settings,
      vouchers,
      counts: { groups: groups.length, ledgers: ledgers.length, vouchers: vouchers.length, stock_items: stockItems.length },
    }
  },

  /** CSV for any tabular report the UI already has. */
  toCsv(rows: Record<string, unknown>[], columns?: { key: string; label: string }[]): string {
    if (!rows.length) return ''
    const cols = columns ?? Object.keys(rows[0]).map((k) => ({ key: k, label: k }))
    const esc = (v: unknown) => {
      const s = v === null || v === undefined ? '' : String(v)
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
    }
    return [cols.map((c) => esc(c.label)).join(','), ...rows.map((r) => cols.map((c) => esc(r[c.key])).join(','))].join('\n')
  },

  /**
   * Tally-style XML for vouchers. Best-effort shape of the ENVELOPE /
   * TALLYMESSAGE structure so the data can be moved into a Tally company;
   * it is an export format, not a certified integration.
   */
  async exportVoucherXml(session: Session, companyId: string, filter: { from?: string; to?: string } = {}) {
    const company = await BookkeepingCompanyService.requireOwned(session, companyId)
    const vouchers = await prisma.bookkeepingVoucher.findMany({
      where: {
        tallyCompanyId: companyId, ...alive, status: 'active',
        ...(filter.from || filter.to ? { date: { ...(filter.from ? { gte: filter.from } : {}), ...(filter.to ? { lte: filter.to } : {}) } } : {}),
      },
      include: { entries: { include: { ledger: { select: { name: true } } } }, voucherType: true },
      orderBy: { date: 'asc' },
    }).then((rs) => rs.map((v) => ({ ...v, entries: v.entries.map(entryNums) })))
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    const ymd = (iso: string) => iso.replace(/-/g, '')
    const body = vouchers.map((v) => `
      <TALLYMESSAGE xmlns:UDF="TallyUDF">
        <VOUCHER VCHTYPE="${esc(v.voucherType.name)}" ACTION="Create">
          <DATE>${ymd(v.date)}</DATE>
          <VOUCHERTYPENAME>${esc(v.voucherType.name)}</VOUCHERTYPENAME>
          <VOUCHERNUMBER>${esc(v.voucherNumber)}</VOUCHERNUMBER>
          <NARRATION>${esc(v.narration ?? '')}</NARRATION>
${v.entries.map((e) => `          <ALLLEDGERENTRIES.LIST>
            <LEDGERNAME>${esc(e.ledger.name)}</LEDGERNAME>
            <ISDEEMEDPOSITIVE>${e.entryType === 'dr' ? 'Yes' : 'No'}</ISDEEMEDPOSITIVE>
            <AMOUNT>${e.entryType === 'dr' ? '-' : ''}${(e.amountPaise / 100).toFixed(2)}</AMOUNT>
          </ALLLEDGERENTRIES.LIST>`).join('\n')}
        </VOUCHER>
      </TALLYMESSAGE>`).join('')
    return `<?xml version="1.0" encoding="UTF-8"?>
<ENVELOPE>
  <HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>
  <BODY>
    <IMPORTDATA>
      <REQUESTDESC>
        <REPORTNAME>Vouchers</REPORTNAME>
        <STATICVARIABLES><SVCURRENTCOMPANY>${esc(company.name)}</SVCURRENTCOMPANY></STATICVARIABLES>
      </REQUESTDESC>
      <REQUESTDATA>${body}
      </REQUESTDATA>
    </IMPORTDATA>
  </BODY>
</ENVELOPE>`
  },

  // ── Backup / restore ───────────────────────────────────────────────

  async createBackup(session: Session, companyId: string, label?: string) {
    const company = await BookkeepingCompanyService.requireOwned(session, companyId)
    const payload = await BookkeepingDataService.exportJson(session, companyId)
    const json = JSON.stringify(payload)
    const row = await prisma.bookkeepingBackup.create({
      data: {
        tallyCompanyId: companyId,
        label: label?.trim() || `${company.name} — ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`,
        payloadJson: json,
        sizeBytes: Buffer.byteLength(json, 'utf8'),
        voucherCount: payload.counts.vouchers,
        ledgerCount: payload.counts.ledgers,
        createdByUserId: session.userId,
      },
    })
    return { id: row.id, label: row.label, size_bytes: row.sizeBytes, voucher_count: row.voucherCount, ledger_count: row.ledgerCount, created_at: row.createdAt.toISOString() }
  },

  async listBackups(session: Session, companyId: string) {
    await BookkeepingCompanyService.requireOwned(session, companyId)
    const rows = await prisma.bookkeepingBackup.findMany({
      where: { tallyCompanyId: companyId }, orderBy: { createdAt: 'desc' },
      select: { id: true, label: true, sizeBytes: true, voucherCount: true, ledgerCount: true, createdAt: true, createdByUserId: true },
    })
    return rows.map((r) => ({
      id: r.id, label: r.label, size_bytes: r.sizeBytes, voucher_count: r.voucherCount,
      ledger_count: r.ledgerCount, created_at: r.createdAt.toISOString(), created_by: r.createdByUserId,
    }))
  },

  async downloadBackup(session: Session, companyId: string, backupId: string) {
    await BookkeepingCompanyService.requireOwned(session, companyId)
    const row = await prisma.bookkeepingBackup.findFirst({ where: { id: backupId, tallyCompanyId: companyId } })
    if (!row) throw ApiError.notFound('No such backup.')
    return { label: row.label, payload: row.payloadJson }
  },

  /**
   * Restore into a NEW company. The source company is untouched, and the
   * caller must name the new company — there is no in-place overwrite
   * path in the UI, by design.
   */
  async restoreBackup(session: Session, companyId: string, backupId: string, newCompanyName: string) {
    await BookkeepingCompanyService.requireOwned(session, companyId)
    const row = await prisma.bookkeepingBackup.findFirst({ where: { id: backupId, tallyCompanyId: companyId } })
    if (!row) throw ApiError.notFound('No such backup.')
    const name = newCompanyName.trim()
    if (!name) throw ApiError.badRequest('A name for the restored company is required.')

    let payload: Awaited<ReturnType<typeof BookkeepingDataService.exportJson>>
    try { payload = JSON.parse(row.payloadJson) } catch { throw ApiError.unprocessable('corrupt_backup', 'This backup could not be parsed.') }
    if (payload.format !== 'auditos.tally.company.v1') throw ApiError.unprocessable('unknown_format', 'Unrecognised backup format.')

    const created = await BookkeepingCompanyService.create(session, {
      name,
      booksBeginFrom: payload.company.booksBeginFrom,
      fyBeginMonth: payload.company.fyBeginMonth,
      gstin: payload.company.gstin ?? undefined,
      pan: payload.company.pan ?? undefined,
      state: payload.company.state ?? undefined,
      address: payload.company.address ?? undefined,
    })

    // Map old ids to new ones as each layer is recreated.
    const groupMap = new Map<string, string>()
    const existingGroups = await prisma.bookkeepingGroup.findMany({ where: { tallyCompanyId: created.id, ...alive }, select: { id: true, name: true } })
    const byName = new Map(existingGroups.map((g) => [g.name, g.id]))
    for (const g of payload.groups) {
      const already = byName.get(g.name)
      if (already) { groupMap.set(g.id, already); continue }
      const row2 = await prisma.bookkeepingGroup.create({
        data: {
          tallyCompanyId: created.id, name: g.name, nature: g.nature, affectsPL: g.affectsPL,
          parentGroupId: g.parentGroupId ? groupMap.get(g.parentGroupId) ?? null : null,
        },
      })
      groupMap.set(g.id, row2.id)
    }
    const ledgerMap = new Map<string, string>()
    for (const l of payload.ledgers) {
      const existing = await prisma.bookkeepingLedger.findFirst({ where: { tallyCompanyId: created.id, name: l.name, ...alive }, select: { id: true } })
      if (existing) { ledgerMap.set(l.id, existing.id); continue }
      const row2 = await prisma.bookkeepingLedger.create({
        data: {
          tallyCompanyId: created.id, name: l.name, groupId: groupMap.get(l.groupId)!,
          openingBalancePaise: l.openingBalancePaise, openingBalanceType: l.openingBalanceType,
          gstin: l.gstin, pan: l.pan, state: l.state, address: l.address, contact: l.contact,
          creditPeriodDays: l.creditPeriodDays, taxConfigJson: l.taxConfigJson,
          bankAccountName: l.bankAccountName, bankAccountNumber: l.bankAccountNumber, bankIfsc: l.bankIfsc,
        },
      })
      ledgerMap.set(l.id, row2.id)
    }
    let vouchersRestored = 0
    const voucherFailures: string[] = []
    for (const v of payload.vouchers) {
      if (v.status !== 'active') continue
      try {
        await postVoucher(created.id, {
          voucherTypeCode: v.voucherTypeCode,
          date: v.date,
          voucherNumber: v.voucherNumber,
          narration: v.narration,
          referenceNumber: v.referenceNumber,
          partyLedgerId: v.partyLedgerId ? ledgerMap.get(v.partyLedgerId) ?? null : null,
          placeOfSupply: v.placeOfSupply,
          roundOffPaise: v.roundOffPaise,
          entries: v.entries.map((e) => ({
            ledgerId: ledgerMap.get(e.ledgerId)!,
            entryType: e.entryType as 'dr' | 'cr',
            amountPaise: e.amountPaise,
            narration: e.narration,
            isPartyLedger: e.isPartyLedger,
          })),
        }, session.userId)
        vouchersRestored++
      } catch (e) {
        voucherFailures.push(`${v.voucherNumber}: ${e instanceof Error ? e.message : 'failed'}`)
      }
    }
    return {
      restored_company_id: created.id,
      restored_company_name: created.name,
      groups: groupMap.size, ledgers: ledgerMap.size,
      vouchers_restored: vouchersRestored,
      voucher_failures: voucherFailures.slice(0, 25),
    }
  },

  /** Post-restore proof: the two companies' trial balances should agree. */
  async verifyRestore(session: Session, sourceCompanyId: string, restoredCompanyId: string) {
    await BookkeepingCompanyService.requireOwned(session, sourceCompanyId)
    await BookkeepingCompanyService.requireOwned(session, restoredCompanyId)
    const [a, b] = await Promise.all([trialBalance(sourceCompanyId, {}), trialBalance(restoredCompanyId, {})])
    const [la, lb] = await Promise.all([ledgerBalances(sourceCompanyId, {}), ledgerBalances(restoredCompanyId, {})])
    const mapB = new Map(lb.map((l) => [l.ledgerName, l.closingPaise]))
    const mismatches = la
      .filter((l) => (mapB.get(l.ledgerName) ?? 0) !== l.closingPaise)
      .map((l) => ({ ledger: l.ledgerName, source_paise: l.closingPaise, restored_paise: mapB.get(l.ledgerName) ?? null }))
    // Ledger totals only — the TB's debit side also carries item-master
    // opening stock, which is not part of what a restore copies.
    const debitA = a.totals.closingDebitPaise - a.totals.openingStockPaise
    const debitB = b.totals.closingDebitPaise - b.totals.openingStockPaise
    return {
      source_total_debit_paise: debitA,
      restored_total_debit_paise: debitB,
      matches: mismatches.length === 0 && debitA === debitB,
      mismatches: mismatches.slice(0, 50),
    }
  },
}
