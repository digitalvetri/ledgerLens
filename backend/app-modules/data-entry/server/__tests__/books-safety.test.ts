import { beforeAll, describe, expect, it } from 'vitest'
import { startHarness, uid, type Harness } from './harness'

/**
 * Engine safety (stage 2 of the double-entry audit):
 *   1. a hand-typed number on an auto series never jams the series;
 *   2. cancelling a voucher frees its bank-statement match; altering it keeps the match when the bank line is unchanged;
 *   3. restore refuses a date before the books begin;
 *   4. a group's P&L flag always follows its nature, and no group can sit under its own sub-group;
 *   5. every company has a Suspense A/c group.
 */
let h: Harness
let prisma!: Harness['prisma']
let companyId = ''
const L: Record<string, string> = {}
const C = () => `/api/bookkeeping/companies/${companyId}`
const api = (path: string, opts: { method?: string; body?: unknown } = {}) => h.api(path, opts)

async function ledger(name: string, groupName: string) {
  const g = await prisma.bookkeepingGroup.findFirstOrThrow({ where: { tallyCompanyId: companyId, name: groupName } })
  const r = await api(`${C()}/ledgers`, { method: 'POST', body: { name, group_id: g.id } })
  expect(r.status, JSON.stringify(r.body)).toBe(201)
  return r.body.data.id as string
}

async function payment(date: string, amount: number, voucherNumber?: string) {
  const r = await api(`${C()}/vouchers`, {
    method: 'POST',
    body: {
      voucher_type_code: 'payment', date, ...(voucherNumber ? { voucher_number: voucherNumber } : {}),
      entries: [
        { ledger_id: L.rent, entry_type: 'dr', amount_paise: amount },
        { ledger_id: L.bank, entry_type: 'cr', amount_paise: amount },
      ],
    },
  })
  expect(r.status, JSON.stringify(r.body)).toBe(201)
  return r.body.data as { id: string; voucher_number: string }
}

/** A statement line matched to the voucher's bank line (as the Banking page does). */
async function matched(voucherId: string, amount: number) {
  const line = await prisma.bookkeepingBankStatementLine.create({
    data: { tallyCompanyId: companyId, bankLedgerId: L.bank, date: '2026-05-02', description: uid('NEFT RENT'), debitPaise: amount, creditPaise: 0, status: 'matched', matchedAt: new Date() },
  })
  const entry = await prisma.bookkeepingVoucherEntry.findFirstOrThrow({ where: { voucherId, ledgerId: L.bank } })
  await prisma.bookkeepingVoucherEntry.update({ where: { id: entry.id }, data: { bankStatementLineId: line.id, bankDate: '2026-05-02', reconciledAt: new Date() } })
  return line.id
}
const lineStatus = async (id: string) => (await prisma.bookkeepingBankStatementLine.findFirstOrThrow({ where: { id } })).status

beforeAll(async () => {
  h = await startHarness()
  prisma = h.prisma
  const c = await api('/api/bookkeeping/companies', { method: 'POST', body: { name: uid('Safety Co'), books_begin_from: '2026-04-01' } })
  expect(c.status, JSON.stringify(c.body)).toBe(201)
  companyId = c.body.data.id
  L.bank = await ledger(uid('HDFC Bank'), 'Bank Accounts')
  L.rent = await ledger(uid('Rent'), 'Indirect Expenses')
})

describe('Books engine safety', () => {
  it('skips a number already typed by hand instead of jamming the series', async () => {
    const first = await payment('2026-05-01', 1_000)
    const next = first.voucher_number.replace(/\d+/, (d) => String(Number(d) + 1).padStart(d.length, '0'))
    await payment('2026-05-01', 1_000, next) // typed by hand: the counter does not move
    const auto = await payment('2026-05-01', 1_000)
    expect(auto.voucher_number).not.toBe(next)
    expect(auto.voucher_number).not.toBe(first.voucher_number)
  })

  it('numbering restarts in a new financial year; the old year keeps its numbers', async () => {
    const fy2 = await api(`${C()}/financial-years`, { method: 'POST', body: { label: '2027-28', start_date: '2027-04-01', end_date: '2028-03-31' } })
    expect(fy2.status, JSON.stringify(fy2.body)).toBe(201)
    const before = await payment('2026-05-03', 1_000)
    const next = await payment('2027-04-05', 1_000)
    expect(next.voucher_number).toMatch(/0001/)
    expect(before.voucher_number).not.toMatch(/0001$/)
    const again = await payment('2026-05-03', 1_000)
    expect(Number(again.voucher_number.match(/\d+/)![0])).toBe(Number(before.voucher_number.match(/\d+/)![0]) + 1)
  })

  it('cancelling a voucher puts its statement line back to unmatched', async () => {
    const v = await payment('2026-05-02', 5_000)
    const line = await matched(v.id, 5_000)
    expect((await api(`${C()}/vouchers/${v.id}/cancel`, { method: 'POST', body: { reason: 'wrong' } })).status).toBe(200)
    expect(await lineStatus(line)).toBe('unmatched')
  })

  it('altering keeps the match when the bank line is unchanged, frees it when the amount changes', async () => {
    const v = await payment('2026-05-02', 7_000)
    const line = await matched(v.id, 7_000)
    const alter = (amount: number, narration: string) => api(`${C()}/vouchers/${v.id}`, {
      method: 'PATCH',
      body: { date: '2026-05-02', narration, entries: [{ ledger_id: L.rent, entry_type: 'dr', amount_paise: amount }, { ledger_id: L.bank, entry_type: 'cr', amount_paise: amount }] },
    })
    expect((await alter(7_000, 'rent for May')).status).toBe(200)
    expect(await lineStatus(line)).toBe('matched')
    const kept = await prisma.bookkeepingVoucherEntry.findFirstOrThrow({ where: { voucherId: v.id, ledgerId: L.bank } })
    expect(kept.bankStatementLineId).toBe(line)
    expect((await alter(8_000, 'rent for May, corrected')).status).toBe(200)
    expect(await lineStatus(line)).toBe('unmatched')
  })

  it('a group cannot be an expense group outside P&L, nor sit under its own sub-group', async () => {
    const indirect = await prisma.bookkeepingGroup.findFirstOrThrow({ where: { tallyCompanyId: companyId, name: 'Indirect Expenses' } })
    const bad = await api(`${C()}/groups`, { method: 'POST', body: { name: uid('Odd'), parent_group_id: indirect.id, nature: 'assets', affects_pl: true } })
    expect(bad.status).toBe(400)
    const a = await api(`${C()}/groups`, { method: 'POST', body: { name: uid('Admin'), parent_group_id: indirect.id } })
    expect(a.status, JSON.stringify(a.body)).toBe(201)
    const b = await api(`${C()}/groups`, { method: 'POST', body: { name: uid('Admin HO'), parent_group_id: a.body.data.id } })
    expect(b.status).toBe(201)
    const loop = await api(`${C()}/groups/${a.body.data.id}`, { method: 'PATCH', body: { parent_group_id: b.body.data.id } })
    expect(loop.status).toBe(400)
  })

  it('a year with a balance left in Suspense A/c cannot be closed', async () => {
    const suspense = await ledger(uid('Suspense A/c'), 'Suspense A/c')
    const j = await api(`${C()}/vouchers`, { method: 'POST', body: { voucher_type_code: 'journal', date: '2026-06-01', entries: [{ ledger_id: suspense, entry_type: 'dr', amount_paise: 2_000 }, { ledger_id: L.bank, entry_type: 'cr', amount_paise: 2_000 }] } })
    expect(j.status, JSON.stringify(j.body)).toBe(201)
    const fy = await prisma.bookkeepingFinancialYear.findFirstOrThrow({ where: { tallyCompanyId: companyId } })
    const r = await api(`${C()}/financial-years/${fy.id}/close`, { method: 'PATCH' })
    expect(r.status).toBe(422)
    expect(r.body.error?.code ?? r.body.code).toBe('suspense_not_clear')
  })

  it('GST set-off: output cleared, IGST credit used first, the rest to GST Payable — once per period', async () => {
    const g = async (n: string) => (await prisma.bookkeepingLedger.findFirstOrThrow({ where: { tallyCompanyId: companyId, name: n } })).id
    const party = await ledger(uid('Customer'), 'Sundry Debtors')
    const sales = await g('Sales'), oc = await g('Output CGST'), os = await g('Output SGST'), ii = await g('Input IGST')
    const post = (entries: unknown[]) => api(`${C()}/vouchers`, { method: 'POST', body: { voucher_type_code: 'journal', date: '2026-07-10', entries } })
    expect((await post([{ ledger_id: party, entry_type: 'dr', amount_paise: 1_180_00 }, { ledger_id: sales, entry_type: 'cr', amount_paise: 1_000_00 }, { ledger_id: oc, entry_type: 'cr', amount_paise: 90_00 }, { ledger_id: os, entry_type: 'cr', amount_paise: 90_00 }])).status).toBe(201)
    expect((await post([{ ledger_id: ii, entry_type: 'dr', amount_paise: 100_00 }, { ledger_id: L.bank, entry_type: 'cr', amount_paise: 100_00 }])).status).toBe(201)
    const r = await api(`${C()}/gst/set-off`, { method: 'POST', body: { period_end: '2026-07-31' } })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body.data.payable).toEqual({ igst: 0, cgst: 0, sgst: 80_00, cess: 0 })
    const v = await prisma.bookkeepingVoucher.findFirstOrThrow({ where: { id: r.body.data.voucherId }, include: { entries: { include: { ledger: true } } } })
    const lines = v.entries.map((e: { entryType: string; amountPaise: unknown; ledger: { name: string } }) => `${e.entryType} ${e.ledger.name} ${Number(e.amountPaise)}`).sort()
    expect(lines).toEqual(['cr GST Payable 8000', 'cr Input IGST 10000', 'dr Output CGST 9000', 'dr Output SGST 9000'])
    const again = await api(`${C()}/gst/set-off`, { method: 'POST', body: { period_end: '2026-07-31' } })
    expect(again.body.data.voucherId).toBe(v.id)
  })

  it('has a Suspense A/c group', async () => {
    const g = await prisma.bookkeepingGroup.findFirst({ where: { tallyCompanyId: companyId, name: 'Suspense A/c' } })
    expect(g?.affectsPL).toBe(false)
  })
})
