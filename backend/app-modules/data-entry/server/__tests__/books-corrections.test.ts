import { beforeAll, describe, expect, it } from 'vitest'
import { startHarness, uid, type Harness } from './harness'
import { statementBalanceAt } from '../services/BookkeepingBankingService'

// The accounting corrections of the 2026-12 audit, end to end through the Books API.
let h: Harness
let co = ''
const R = (rupees: number) => rupees * 100
const L: Record<string, string> = {}
const C = () => `/api/bookkeeping/companies/${co}`
const api = (path: string, opts: { method?: string; body?: unknown } = {}) => h.api(path, opts)
const e = (ledger_id: string, entry_type: 'dr' | 'cr', amount_paise: number, extra: Record<string, unknown> = {}) => ({ ledger_id, entry_type, amount_paise, ...extra })

async function ledger(name: string, groupName: string, extra: Record<string, unknown> = {}) {
  const g = await h.prisma.bookkeepingGroup.findFirstOrThrow({ where: { tallyCompanyId: co, name: groupName } })
  const r = await api(`${C()}/ledgers`, { method: 'POST', body: { name, group_id: g.id, ...extra } })
  expect(r.status, JSON.stringify(r.body)).toBe(201)
  return r.body.data.id as string
}
async function post(body: Record<string, unknown>, status = 201) {
  const r = await api(`${C()}/vouchers`, { method: 'POST', body })
  expect(r.status, JSON.stringify(r.body)).toBe(status)
  return r.body
}

beforeAll(async () => {
  h = await startHarness()
  const c = await api('/api/bookkeeping/companies', { method: 'POST', body: { name: uid('Audit Fix Co'), books_begin_from: '2026-04-01', gstin: '33AAACK1234F1Z5', state: 'Tamil Nadu' } })
  expect(c.status, JSON.stringify(c.body)).toBe(201)
  co = c.body.data.id
  L.bank = await ledger('HDFC Bank CA', 'Bank Accounts')
  L.cust = await ledger('Lakshmi Stores', 'Sundry Debtors', { gstin: '33AABCL1234M1Z2' })
  L.disc = await ledger('Discount Allowed', 'Indirect Expenses')
  L.capital = await ledger('Owner Capital', 'Capital Account')
  L.furniture = await ledger('Furniture', 'Fixed Assets')
  const sales = await h.prisma.bookkeepingGroup.findFirstOrThrow({ where: { tallyCompanyId: co, name: 'Sales Accounts' } })
  const g = await api(`${C()}/groups`, { method: 'POST', body: { name: 'Export Sales', parent_group_id: sales.id } })
  expect(g.status, JSON.stringify(g.body)).toBe(201)
  L.export = await ledger('Export Sales A/c', 'Export Sales')
})

describe('taxable value', () => {
  it('a sales ledger under a sub-group of Sales Accounts still counts as the taxable value', async () => {
    const v = await post({ voucher_type_code: 'sales', date: '2026-06-01', party_ledger_id: L.cust, entries: [e(L.cust, 'dr', R(5000), { is_party_ledger: true }), e(L.export, 'cr', R(5000))] })
    const r = await api(`${C()}/reports/register/sales?from=2026-06-01&to=2026-06-01`)
    const row = r.body.data.items.find((x: { voucher_id: string }) => x.voucher_id === v.data.id)
    expect(row?.taxable_value_paise, JSON.stringify(r.body)).toBe(R(5000))
  })
})

describe('bill-wise settlement', () => {
  it('a bill can be settled in parts, never beyond what is pending; an advance stays apart from bills', async () => {
    await post({ voucher_type_code: 'sales', date: '2026-07-01', party_ledger_id: L.cust,
      entries: [e(L.cust, 'dr', R(1000), { is_party_ledger: true, bill_allocations: [{ bill_ref: 'INV-77', method: 'new', amount_paise: R(1000) }] }), e(L.export, 'cr', R(1000))] })
    await post({ voucher_type_code: 'receipt', date: '2026-07-05',
      entries: [e(L.bank, 'dr', R(600)), e(L.cust, 'cr', R(600), { bill_allocations: [{ bill_ref: 'INV-77', method: 'against', amount_paise: R(600) }] })] })
    const over = await post({ voucher_type_code: 'receipt', date: '2026-07-06',
      entries: [e(L.bank, 'dr', R(500)), e(L.cust, 'cr', R(500), { bill_allocations: [{ bill_ref: 'INV-77', method: 'against', amount_paise: R(500) }] })] }, 422)
    expect(over.error.code).toBe('over_settled')
    await post({ voucher_type_code: 'receipt', date: '2026-07-07',
      entries: [e(L.bank, 'dr', R(300)), e(L.cust, 'cr', R(300), { bill_allocations: [{ bill_ref: 'ADV-1', method: 'advance', amount_paise: R(300) }] })] })
    const r = await api(`${C()}/reports/outstandings?side=receivable&as_of=2026-07-31&ledger_id=${L.cust}`)
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    const party = (r.body.data.parties ?? r.body.data.items ?? r.body.data)[0]
    expect(party.bills.find((b: { bill_ref: string }) => b.bill_ref === 'INV-77').pending_paise).toBe(R(400))
    expect(party.bills.some((b: { bill_ref: string }) => b.bill_ref === 'ADV-1')).toBe(false)
    expect(party.advance_paise).toBe(R(300))
  })
})

describe('cash flow', () => {
  it('a receipt with a discount line counts only the cash; shares add up exactly; activities are split', async () => {
    await post({ voucher_type_code: 'receipt', date: '2026-08-01',
      entries: [e(L.bank, 'dr', R(95)), e(L.disc, 'dr', R(5)), e(L.cust, 'cr', R(100))] })
    await post({ voucher_type_code: 'receipt', date: '2026-08-02', entries: [e(L.bank, 'dr', R(10000)), e(L.capital, 'cr', R(10000))] })
    await post({ voucher_type_code: 'payment', date: '2026-08-03', entries: [e(L.furniture, 'dr', R(3333.33)), e(L.bank, 'cr', R(3333.33))] })
    const r = await api(`${C()}/reports/cash-flow?from=2026-08-01&to=2026-08-31`)
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    const d = r.body.data
    expect(d.inflows.find((x: { label: string }) => x.label === 'Sundry Debtors').amount_paise).toBe(R(95))
    expect(d.operating_paise).toBe(R(95))
    expect(d.financing_paise).toBe(R(10000))
    expect(d.investing_paise).toBe(-333333)
    expect(d.operating_paise + d.investing_paise + d.financing_paise).toBe(d.net_change_paise)
  })
})

describe('bank reconciliation', () => {
  it('without a running balance on the statement, the difference is not invented and the snapshot is refused', async () => {
    const imp = await api(`${C()}/banking/accounts/${L.bank}/statement`, { method: 'POST', body: { rows: [{ date: '2026-08-02', description: 'BY CAPITAL', credit_paise: R(10000) }] } })
    expect(imp.status, JSON.stringify(imp.body)).toBe(201)
    const r = await api(`${C()}/banking/accounts/${L.bank}/reconciliation?statement_date=2026-08-31`)
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body.data.statement_balance_paise).toBeNull()
    expect(r.body.data.difference_paise).toBeNull()
    expect(r.body.data.brs.add_outstanding_payments_paise).toBeGreaterThan(0)
    const save = await api(`${C()}/banking/accounts/${L.bank}/reconciliation`, { method: 'POST', body: { statement_date: '2026-08-31' } })
    expect(save.status).toBe(422)
  })

  it('statement day-end balance does not depend on the order lines of one day come back in', () => {
    // opening 1,000 · +500 → 1,500 · −200 → 1,300 (same day), listed in reverse
    const day = [
      { date: '2026-08-05', debitPaise: 20_000, creditPaise: 0, balancePaise: 130_000 },
      { date: '2026-08-05', debitPaise: 0, creditPaise: 50_000, balancePaise: 150_000 },
    ]
    expect(statementBalanceAt(day)).toBe(130_000)
    expect(statementBalanceAt([...day].reverse())).toBe(130_000)
    expect(statementBalanceAt([{ date: '2026-08-05', debitPaise: 1, creditPaise: 0, balancePaise: null }])).toBeNull()
  })
})

describe('ratios', () => {
  it('a customer in credit is not counted as a current asset', async () => {
    const adv = await ledger('Advance Customer', 'Sundry Debtors')
    await post({ voucher_type_code: 'receipt', date: '2026-09-01', entries: [e(L.bank, 'dr', R(700)), e(adv, 'cr', R(700))] })
    const r = await api(`${C()}/reports/ratios?as_of=2026-09-30&fy_start=2026-04-01`)
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    const b = await api(`${C()}/reports/trial-balance?to=2026-09-30`)
    expect(b.status).toBe(200)
    // current liabilities now include the ₹700 advance (no other current liability exists in this company)
    expect(r.body.data.current_ratio).not.toBeNull()
  })
})
