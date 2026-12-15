import { prisma, alive } from '../lib/prisma'
import { ledgerBalances } from './balances'
import { parseTaxConfig } from './posting'
import { toNum } from '../lib/money'
import { isInterState, stateCode, gstinState } from './voucherMath'

/**
 * What the GST return needs beyond the purchase / debit-note vouchers, read from the same posted vouchers:
 *
 *  - input GST on expense bills, which Books writes as a Journal (on credit), Payment or Receipt. Such a voucher is a
 *    supply when it also carries the expense (or the asset) itself; a set-off, a tax payment or an opening does not,
 *    so it is never counted. A credit on the Input ledger against an expense is credit reversed: it reduces it.
 *  - input GST moved to "Input … - ITC on Hold": not available until it is moved back.
 *  - reverse charge: the tax the client owes itself, kept apart from output tax because it is paid in cash and no
 *    credit can be used for it; and the credit of that tax, available only as far as the tax has been paid.
 */
export type GstHeads = { cgst: number; sgst: number; igst: number; cess: number }
const heads = (): GstHeads => ({ cgst: 0, sgst: 0, igst: 0, cess: 0 })
export const sumHeads = (h: GstHeads) => h.cgst + h.sgst + h.igst + h.cess

export interface GstCreditPosition {
  /** input GST on expense vouchers (not purchases / debit notes), credit reversals taken off */
  expense: GstHeads
  expenseTaxablePaise: number
  onHold: GstHeads
  reverseCharge: { taxablePaise: number; due: GstHeads; paidPaise: number; pendingCredit: GstHeads }
}

export const HOLD_LEDGER = /\bitc on hold\b/i
const RCM_LEDGER = /\b(reverse charge|rcm)\b/i
const ROUND_OFF = /^round(ing)?[ -]?off/i

export async function gstCreditPosition(companyId: string, filter: { from?: string | null; to?: string | null }): Promise<GstCreditPosition> {
  const out: GstCreditPosition = { expense: heads(), expenseTaxablePaise: 0, onHold: heads(), reverseCharge: { taxablePaise: 0, due: heads(), paidPaise: 0, pendingCredit: heads() } }
  const [ledgers, balances] = await Promise.all([
    prisma.bookkeepingLedger.findMany({ where: { tallyCompanyId: companyId, ...alive }, select: { id: true, name: true, taxConfigJson: true, openingBalancePaise: true, openingBalanceType: true } }),
    ledgerBalances(companyId, {}),
  ])
  const groupOf = new Map(balances.map((b) => [b.ledgerId, b]))
  const input = new Map<string, keyof GstHeads>()
  const output = new Set<string>(), hold = new Set<string>(), rcm = new Set<string>()
  for (const l of ledgers) {
    const cfg = parseTaxConfig(l.taxConfigJson)
    if (cfg.gst_component) {
      if (cfg.gst_direction === 'output') output.add(l.id)
      else if (cfg.gst_direction === 'input') input.set(l.id, cfg.gst_component)
    } else if (HOLD_LEDGER.test(l.name)) hold.add(l.id)
    else if (RCM_LEDGER.test(l.name) && !/\b(input|itc)\b/i.test(l.name) && groupOf.get(l.id)?.nature === 'liabilities') rcm.add(l.id)
  }
  const watched = [...input.keys(), ...rcm]
  if (!watched.length) return out
  const touching = await prisma.bookkeepingVoucherEntry.findMany({
    where: { tallyCompanyId: companyId, ledgerId: { in: watched }, voucher: { status: 'active', ...alive } },
    select: { voucherId: true },
  })
  const ids = [...new Set(touching.map((t) => t.voucherId))]
  if (!ids.length) return out
  const [vouchers, company] = await Promise.all([
    prisma.bookkeepingVoucher.findMany({
      where: { tallyCompanyId: companyId, id: { in: ids } },
      select: {
        id: true, date: true, voucherTypeCode: true, placeOfSupply: true,
        partyLedger: { select: { gstin: true, state: true } },
        entries: { select: { ledgerId: true, entryType: true, amountPaise: true } },
      },
    }),
    prisma.bookkeepingCompany.findFirst({ where: { id: companyId }, select: { gstin: true, state: true } }),
  ])
  const nameOf = new Map(ledgers.map((l) => [l.id, l.name]))
  const isCost = (id: string) => {
    const g = groupOf.get(id)
    return !!g && !input.has(id) && (g.nature === 'expenses' || g.primaryGroupName === 'Fixed Assets')
  }
  const inPeriod = (d: string) => (!filter.from || d >= filter.from) && (!filter.to || d <= filter.to)

  // Reverse-charge tax is paid oldest first: what was owed before this period takes the payments before it does.
  let owedBefore = ledgers.filter((l) => rcm.has(l.id)).reduce((n, l) => n + (l.openingBalanceType === 'cr' ? 1 : -1) * toNum(l.openingBalancePaise), 0)
  let paidEver = 0
  const rcmCredit = heads()
  for (const v of vouchers) {
    const lines = v.entries.map((e) => ({ id: e.ledgerId, signed: (e.entryType === 'dr' ? 1 : -1) * toNum(e.amountPaise) }))
    const credit = heads()
    for (const l of lines) { const h = input.get(l.id); if (h) credit[h] += l.signed }
    const trade = v.voucherTypeCode === 'purchase' || v.voucherTypeCode === 'debit_note'
    const onRcm = -lines.filter((l) => rcm.has(l.id)).reduce((n, l) => n + l.signed, 0) // credit = tax owed
    const here = inPeriod(v.date)
    const cost = lines.filter((l) => isCost(l.id) && !ROUND_OFF.test(nameOf.get(l.id) ?? '')).reduce((n, l) => n + l.signed, 0)

    if (onRcm < 0 && v.voucherTypeCode !== 'debit_note') {
      // Dr the liability / Cr bank or cash: the tax was paid. Any other debit only moves it and is not a payment.
      if (lines.some((l) => l.signed < 0 && ['Bank Accounts', 'Cash-in-Hand'].includes(groupOf.get(l.id)?.primaryGroupName ?? ''))) paidEver -= onRcm
    } else if (onRcm !== 0) {
      if (!here) { if (filter.from && v.date < filter.from) owedBefore += onRcm }
      else {
        out.reverseCharge.taxablePaise += cost
        if (Math.abs(sumHeads(credit)) === Math.abs(onRcm)) for (const k of ['cgst', 'sgst', 'igst', 'cess'] as const) { out.reverseCharge.due[k] += credit[k]; rcmCredit[k] += credit[k] }
        else {
          // The credit was not taken (blocked): the head follows the two states, as on any inward supply.
          const inter = isInterState({
            flow: 'inward', placeOfSupply: v.placeOfSupply,
            companyState: gstinState(company?.gstin) ?? stateCode(company?.state), partyState: gstinState(v.partyLedger?.gstin) ?? stateCode(v.partyLedger?.state),
          })
          if (inter) out.reverseCharge.due.igst += onRcm
          else { const half = Math.trunc(onRcm / 2); out.reverseCharge.due.cgst += half; out.reverseCharge.due.sgst += onRcm - half }
          for (const k of ['cgst', 'sgst', 'igst', 'cess'] as const) rcmCredit[k] += credit[k]
        }
      }
    }
    if (!here || trade) continue
    if (lines.some((l) => hold.has(l.id))) { for (const k of ['cgst', 'sgst', 'igst', 'cess'] as const) out.onHold[k] -= credit[k]; continue }
    if (sumHeads(credit) === 0 || lines.some((l) => output.has(l.id)) || !lines.some((l) => isCost(l.id))) continue
    for (const k of ['cgst', 'sgst', 'igst', 'cess'] as const) out.expense[k] += credit[k]
    // A credit reversed into the cost is not a supply: only its tax moves.
    if (sumHeads(credit) > 0) out.expenseTaxablePaise += cost
  }
  const due = sumHeads(out.reverseCharge.due)
  const paid = Math.min(Math.max(paidEver - Math.max(owedBefore, 0), 0), Math.max(due, 0))
  out.reverseCharge.paidPaise = paid
  if (due > 0) for (const k of ['cgst', 'sgst', 'igst', 'cess'] as const) out.reverseCharge.pendingCredit[k] = rcmCredit[k] - Math.floor((rcmCredit[k] * paid) / due)
  return out
}
