import 'server-only'
import { z } from 'zod'
import { HttpError } from '../../shared/server/context'
import type { OwnerContext } from '../../owner/server/owner'
import type { PostVoucherInput } from './engine/posting'
import type { Session } from './lib/auth'
import { writeAudit } from './lib/audit'
import { ApiError } from './lib/http'
import { alive, prisma, runWithDb } from './lib/prisma'
import { ownerBooks } from './ownerBooks'
import { BookkeepingLedgerService } from './services/BookkeepingLedgerService'
import { BookkeepingVoucherService, type VoucherApi } from './services/BookkeepingVoucherService'

/**
 * User login · Vouchers: the vouchers of the business's own Books, listed and corrected by the user. Changes go through
 * the same engine as the Books screens (balanced lines, open year, revision history), and a voucher a person changed is
 * left alone by the automatic sync.
 */
export async function inOwnerBooks<T>(o: OwnerContext, none: T | null, fn: (s: Session, companyId: string) => Promise<T>): Promise<T> {
  return o.db(async (tx) => {
    const b = await ownerBooks(tx, o.firmId, o.clientId)
    if (!b) {
      if (none === null) throw new HttpError(404, 'No such voucher.')
      return none
    }
    const s: Session = { userId: o.user.id, firmId: o.firmId, role: o.role, impersonating: o.impersonating, space: b.space }
    try {
      return await runWithDb({ tx, firmId: o.firmId, userId: o.user.id }, () => fn(s, b.companyId))
    } catch (e) {
      if (e instanceof ApiError) throw new HttpError(e.status, e.message) // thrown on, so the transaction rolls back
      throw e
    }
  })
}

const PAGE = 50
/** Orders are not entries in the books: they have their own page (ownerOrders.ts). */
const ENTRY_TYPES = ['payment', 'receipt', 'contra', 'journal', 'sales', 'purchase', 'debit_note', 'credit_note', 'payroll'] as const
export const listSchema = z.object({
  q: z.string().trim().max(100).optional(),
  type: z.enum(ENTRY_TYPES).optional(),
  offset: z.coerce.number().int().nonnegative().max(1_000_000).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
})

const row = (v: VoucherApi) => ({
  id: v.id, date: v.date, number: v.voucher_number, type: v.voucher_type_code, typeName: v.voucher_type_name ?? v.voucher_type_code,
  party: v.party_name, narration: v.narration, amountPaise: v.grand_total_paise || v.total_debit_paise,
})
export type OwnerVoucherRow = ReturnType<typeof row>
export type OwnerVoucherList = { items: OwnerVoucherRow[]; total: number }

export function listOwnerVouchers(o: OwnerContext, input: z.input<typeof listSchema> = {}): Promise<OwnerVoucherList> {
  const f = listSchema.parse(input)
  return inOwnerBooks<OwnerVoucherList>(o, { items: [], total: 0 }, async (s, companyId) => {
    const r = await BookkeepingVoucherService.list(s, companyId, { status: 'active', q: f.q || undefined, typeCodes: f.type ? [f.type] : [...ENTRY_TYPES], limit: f.limit ?? PAGE, offset: f.offset })
    return { items: r.items.map(row), total: r.total }
  })
}

/** Bank, cash and tax accounts are not named by typing: a slip there would make a second bank account or tax head. */
const FIXED_GROUPS = ['Bank Accounts', 'Bank OD A/c', 'Cash-in-Hand', 'Duties & Taxes']

/** The company's groups, and whether one is (or sits under) a fixed group. */
async function groupsOf(companyId: string) {
  const groups: { id: string; name: string; parentGroupId: string | null }[] = await prisma.bookkeepingGroup.findMany({ where: { tallyCompanyId: companyId, ...alive }, select: { id: true, name: true, parentGroupId: true } })
  const byId = new Map(groups.map((g) => [g.id, g]))
  const fixed = (id: string) => {
    for (let g = byId.get(id), hops = 0; g && hops < 20; g = g.parentGroupId ? byId.get(g.parentGroupId) : undefined, hops++) if (FIXED_GROUPS.includes(g.name)) return true
    return false
  }
  return { groups, byId, fixed }
}

/**
 * The account a typed name means, in place of `ledgerId`: the account that already has that name, else a new one in the
 * same group. The old account keeps its name and its other vouchers.
 */
async function namedLedger(s: Session, companyId: string, ledgerId: string, typed: string, side: 'dr' | 'cr'): Promise<string> {
  const name = typed.replace(/\s+/g, ' ')
  const from = await prisma.bookkeepingLedger.findFirst({ where: { id: ledgerId, tallyCompanyId: companyId, ...alive }, select: { id: true, name: true, groupId: true } })
  if (!from) throw new HttpError(422, 'Choose an account on every line')
  if (from.name.toLowerCase() === name.toLowerCase()) return from.id
  const { groups, byId, fixed } = await groupsOf(companyId)
  if (fixed(from.groupId)) throw new HttpError(400, 'The name of a bank, cash or tax account cannot be typed here. Choose it from the list.')
  const all: { id: string; name: string; active: boolean }[] = await prisma.bookkeepingLedger.findMany({ where: { tallyCompanyId: companyId, ...alive }, select: { id: true, name: true, active: true } })
  const have = all.find((l) => l.name.toLowerCase() === name.toLowerCase())
  if (have && !have.active) throw new HttpError(400, `The account "${have.name}" is switched off. Type another name.`)
  if (have) return have.id
  // A name typed over Suspense says what the money was, so it does not stay in Suspense.
  const known = byId.get(from.groupId)?.name === 'Suspense A/c' ? groups.find((g) => g.name === (side === 'dr' ? 'Indirect Expenses' : 'Indirect Incomes')) : undefined
  const l = await BookkeepingLedgerService.create(s, companyId, { name, groupId: known?.id ?? from.groupId })
  await writeAudit({ actorUserId: s.userId, action: 'tally.ledger_created', entityType: 'TallyLedger', entityId: l.id, after: { company_id: companyId, name: l.name, group_id: l.group_id, owner: true } })
  return l.id
}

/** One voucher with its lines, and the accounts a line can be moved to. */
export function getOwnerVoucher(o: OwnerContext, id: string) {
  return inOwnerBooks(o, null, async (s, companyId) => {
    const v = await BookkeepingVoucherService.get(s, companyId, id)
    const ledgers = await prisma.bookkeepingLedger.findMany({ where: { tallyCompanyId: companyId, active: true, ...alive }, select: { id: true, name: true, groupId: true }, orderBy: { name: 'asc' } })
    const { fixed } = await groupsOf(companyId)
    return {
      ...row(v), status: v.status, version: v.version, reference: v.reference_number,
      /** stock lines carry their own amounts and tax: only the date, bill no. and note are changed here */
      hasItems: !!v.items?.length,
      lines: (v.entries ?? []).map((e) => ({ id: e.id, ledgerId: e.ledger_id, ledger: e.ledger_name, side: e.entry_type, amountPaise: e.amount_paise })),
      /** `fixed`: chosen from the list only, its name is not typed */
      ledgers: (ledgers as { id: string; name: string; groupId: string }[]).map((l) => ({ id: l.id, name: l.name, fixed: fixed(l.groupId) })),
    }
  })
}
export type OwnerVoucher = Awaited<ReturnType<typeof getOwnerVoucher>>

export const editSchema = z.object({
  /** the version on the user's screen: a voucher changed since then is not overwritten */
  version: z.number().int(),
  date: z.iso.date('Enter the date'),
  reference: z.string().trim().max(100).nullable().optional(),
  narration: z.string().trim().max(1000).nullable().optional(),
  lines: z.array(z.object({
    id: z.string().optional(),
    ledgerId: z.uuid('Choose an account on every line'),
    /** a name typed over that account: this line moves to the account with that name, made when there is none */
    name: z.string().trim().min(1, 'Type a name').max(100).optional(),
    side: z.enum(['dr', 'cr']),
    amountPaise: z.number().int().positive('Enter an amount on every line').max(Number.MAX_SAFE_INTEGER),
  })).min(2).max(100),
})

const PARTY_GROUPS = ['Sundry Debtors', 'Sundry Creditors']

export function editOwnerVoucher(o: OwnerContext, id: string, input: unknown): Promise<{ version: number }> {
  const b = editSchema.parse(input)
  return inOwnerBooks(o, null, async (s, companyId) => {
    const v = await BookkeepingVoucherService.get(s, companyId, id)
    if (v.version !== b.version) throw new HttpError(409, 'This voucher was changed meanwhile. Close it and open it again.')
    for (const l of b.lines) if (l.name) l.ledgerId = await namedLedger(s, companyId, l.ledgerId, l.name, l.side)
    const old = new Map((v.entries ?? []).map((e) => [e.id, e]))
    const same = b.lines.length === old.size && b.lines.every((l) => {
      const e = l.id ? old.get(l.id) : undefined
      return e && e.ledger_id === l.ledgerId && e.entry_type === l.side && e.amount_paise === l.amountPaise
    })
    if (v.items?.length && !same) throw new HttpError(400, 'This voucher has stock items, so its accounts and amounts cannot be changed here.')
    const total = (side: 'dr' | 'cr') => b.lines.filter((l) => l.side === side).reduce((n, l) => n + l.amountPaise, 0)
    if (total('dr') !== total('cr')) throw new HttpError(400, 'Debit and credit must be equal.')

    let party = v.party_ledger_id
    const entries: NonNullable<PostVoucherInput['entries']> = []
    for (const l of b.lines) {
      const e = l.id ? old.get(l.id) : undefined
      const kept = e && e.ledger_id === l.ledgerId ? e : undefined
      let isParty = kept?.is_party_ledger ?? false
      if (e?.is_party_ledger && !kept) {
        // The customer / supplier was replaced: the new account is the party when it is one.
        const g = await prisma.bookkeepingLedger.findFirst({ where: { id: l.ledgerId, tallyCompanyId: companyId, ...alive }, select: { group: { select: { name: true } } } })
        isParty = PARTY_GROUPS.includes(g?.group?.name ?? '')
        if (party === e.ledger_id) party = isParty ? l.ledgerId : null
      }
      // Bills this line settles stay on it. One bill follows the new amount; several must still fit in it.
      let bills = kept?.entry_type === l.side ? kept.bill_allocations : []
      if (kept && kept.amount_paise !== l.amountPaise) {
        if (bills.length === 1) bills = [{ ...bills[0], amount_paise: Math.min(l.amountPaise, bills[0].amount_paise === kept.amount_paise ? l.amountPaise : bills[0].amount_paise) }]
        else if (bills.reduce((n, a) => n + a.amount_paise, 0) > l.amountPaise) throw new HttpError(400, `${kept.ledger_name} settles ${bills.length} bills on this voucher, more than the new amount.`)
      }
      entries.push({
        ledgerId: l.ledgerId, entryType: l.side, amountPaise: l.amountPaise, narration: e?.narration ?? null, isPartyLedger: isParty,
        costCentre: e?.cost_centre ?? null, bankDate: kept?.bank_date ?? null,
        billAllocations: bills.map((a) => ({ billRef: a.bill_ref, method: a.method, amountPaise: a.amount_paise, dueDate: a.due_date })) as never,
      })
    }
    // A removed party line no longer names the party.
    if (party && party === v.party_ledger_id && old.size && [...old.values()].some((e) => e.ledger_id === party) && !b.lines.some((l) => l.ledgerId === party)) party = null

    const next = await BookkeepingVoucherService.update(s, companyId, id, {
      date: b.date, voucherNumber: v.voucher_number, referenceNumber: b.reference === undefined ? v.reference_number : b.reference, referenceDate: v.reference_date,
      narration: b.narration === undefined ? v.narration : b.narration, partyLedgerId: party, placeOfSupply: v.place_of_supply, dueDate: v.due_date, roundOffPaise: v.round_off_paise,
      entries,
      items: (v.items ?? []).map((i) => ({
        stockItemId: i.stock_item_id, godownId: i.godown_id, batchId: i.batch_id, direction: i.direction, qtyMilli: i.qty_milli, ratePaise: i.rate_paise,
        discountPct: i.discount_pct, discountPaise: i.discount_paise, amountPaise: i.amount_paise, hsnCode: i.hsn_code, gstRateBp: i.gst_rate_bp,
        cgstPaise: i.cgst_paise, sgstPaise: i.sgst_paise, igstPaise: i.igst_paise, cessPaise: i.cess_paise, description: i.description,
      })),
    })
    await writeAudit({
      actorUserId: o.user.id, action: 'tally.voucher_updated', entityType: 'TallyVoucher', entityId: id,
      before: { voucher_number: v.voucher_number, date: v.date, total_paise: v.grand_total_paise },
      after: { company_id: companyId, voucher_number: next.voucher_number, date: next.date, total_paise: next.grand_total_paise, version: next.version, owner: true },
    })
    return { version: next.version }
  })
}
