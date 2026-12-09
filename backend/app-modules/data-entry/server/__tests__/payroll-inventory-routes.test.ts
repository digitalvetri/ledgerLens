import { beforeAll, describe, expect, it } from 'vitest'
import { startHarness, uid, type Harness } from './harness'

// The Inventory and Payroll routes ported from AuditOS (routes.extended.ts), end to end through the API.
let h: Harness
let co = ''
const C = () => `/api/data-entry/companies/${co}`

async function ledger(name: string, groupName: string) {
  const g = await h.run(() => h.prisma.bookkeepingGroup.findFirstOrThrow({ where: { tallyCompanyId: co, name: groupName } }))
  const r = await h.api(`${C()}/ledgers`, { method: 'POST', body: { name, group_id: g.id } })
  expect(r.status, JSON.stringify(r.body)).toBe(201)
  return r.body.data.id as string
}

beforeAll(async () => {
  h = await startHarness()
  const c = await h.api('/api/data-entry/companies', { method: 'POST', body: { name: uid('Inv Pay Co'), books_begin_from: '2026-04-01' } })
  expect(c.status, JSON.stringify(c.body)).toBe(201)
  co = c.body.data.id
})

describe('Inventory', () => {
  it('creates masters and an item with opening stock, and reports it in the stock summary', async () => {
    const units = await h.api(`${C()}/inventory/units`)
    expect(units.status).toBe(200)
    expect(units.body.data.items.map((u: { name: string }) => u.name)).toContain('Nos')
    const godowns = await h.api(`${C()}/inventory/godowns`)
    expect(godowns.body.data.items[0].name).toBe('Main Location')
    const grp = await h.api(`${C()}/inventory/stock-groups`, { method: 'POST', body: { name: 'Finished goods' } })
    expect(grp.status, JSON.stringify(grp.body)).toBe(201)
    const nos = units.body.data.items.find((u: { name: string }) => u.name === 'Nos')
    const item = await h.api(`${C()}/inventory/items`, {
      method: 'POST',
      body: { name: 'Widget', stock_group_id: grp.body.data.id, unit_id: nos.id, hsn_code: '8471', gst_rate_bp: 1800, opening_qty_milli: 10_000, opening_rate_paise: 10_000 },
    })
    expect(item.status, JSON.stringify(item.body)).toBe(201)
    const list = await h.api(`${C()}/inventory/items`)
    expect(list.body.data.items[0]).toMatchObject({ name: 'Widget', unit_name: 'Nos', stock_group_name: 'Finished goods', opening_qty_milli: 10_000, opening_value_paise: 100_000 })
    const summary = await h.api(`${C()}/inventory/summary?from=2026-04-01&to=2027-03-31`)
    expect(summary.status, JSON.stringify(summary.body)).toBe(200)
    expect(JSON.stringify(summary.body.data)).toContain('Widget')
  })
})

describe('Payroll', () => {
  it('processes a month from salary structures and attendance, and posts a balanced payroll voucher', async () => {
    const salary = await ledger('Salaries', 'Indirect Expenses')
    const pf = await ledger('PF Payable', 'Duties & Taxes')
    const cash = (await h.run(() => h.prisma.bookkeepingLedger.findFirst({ where: { tallyCompanyId: co, name: 'Cash' } })))?.id ?? (await ledger('Office Cash', 'Cash-in-Hand'))

    const emp = await h.api(`${C()}/payroll/employees`, { method: 'POST', body: { name: 'Asha', designation: 'Clerk', date_of_joining: '2026-04-01' } })
    expect(emp.status, JSON.stringify(emp.body)).toBe(201)
    const basic = await h.api(`${C()}/payroll/pay-heads`, { method: 'POST', body: { name: 'Basic', head_type: 'earning', ledger_id: salary } })
    expect(basic.status, JSON.stringify(basic.body)).toBe(201)
    const pfHead = await h.api(`${C()}/payroll/pay-heads`, { method: 'POST', body: { name: 'PF', head_type: 'deduction', calc_type: 'percent_of_basic', percent_bp: 1200, statutory: 'pf', ledger_id: pf } })
    expect(pfHead.status, JSON.stringify(pfHead.body)).toBe(201)
    const st = await h.api(`${C()}/payroll/employees/${emp.body.data.id}/structure`, {
      method: 'PUT', body: { lines: [{ pay_head_id: basic.body.data.id, value_paise: 3_000_000 }, { pay_head_id: pfHead.body.data.id }] },
    })
    expect(st.status, JSON.stringify(st.body)).toBe(200)
    const att = await h.api(`${C()}/payroll/attendance`, { method: 'PUT', body: { period: '2026-05', rows: [{ employee_id: emp.body.data.id, payable_days: 30, present_days: 30 }] } })
    expect(att.status, JSON.stringify(att.body)).toBe(200)

    const run = await h.api(`${C()}/payroll/runs`, { method: 'POST', body: { period: '2026-05' } })
    expect(run.status, JSON.stringify(run.body)).toBe(201)
    expect(run.body.data).toMatchObject({ gross_paise: 3_000_000, deductions_paise: 360_000, net_paise: 2_640_000, status: 'processed' })

    const posted = await h.api(`${C()}/payroll/runs/${run.body.data.id}/post`, { method: 'POST', body: { date: '2026-05-31', payment_ledger_id: cash } })
    expect(posted.status, JSON.stringify(posted.body)).toBe(200)
    expect(posted.body.data.status).toBe('posted')
    const v = await h.api(`${C()}/vouchers/${posted.body.data.voucher_id}`)
    expect(v.status).toBe(200)
    expect(v.body.data.total_debit_paise).toBe(3_000_000)
    expect(v.body.data.total_credit_paise).toBe(3_000_000)

    // Loss of pay: Basic is cut to the days present, and PF (12% of Basic) runs on that earned Basic — 12% of
    // ₹28,000, not of the full ₹30,000.
    const lop = await h.api(`${C()}/payroll/attendance`, { method: 'PUT', body: { period: '2026-06', rows: [{ employee_id: emp.body.data.id, payable_days: 30, present_days: 28, lop_days: 2 }] } })
    expect(lop.status, JSON.stringify(lop.body)).toBe(200)
    const june = await h.api(`${C()}/payroll/runs`, { method: 'POST', body: { period: '2026-06' } })
    expect(june.status, JSON.stringify(june.body)).toBe(201)
    expect(june.body.data).toMatchObject({ gross_paise: 2_800_000, deductions_paise: 336_000, net_paise: 2_464_000 })

    // A deduction with no ledger is never folded into the salary expense (the PF owed would vanish): posting stops.
    const tds = await h.api(`${C()}/payroll/pay-heads`, { method: 'POST', body: { name: 'TDS', head_type: 'deduction', calc_type: 'flat', value_paise: 50_000 } })
    expect(tds.status, JSON.stringify(tds.body)).toBe(201)
    await h.api(`${C()}/payroll/employees/${emp.body.data.id}/structure`, {
      method: 'PUT', body: { lines: [{ pay_head_id: basic.body.data.id, value_paise: 3_000_000 }, { pay_head_id: pfHead.body.data.id }, { pay_head_id: tds.body.data.id, value_paise: 50_000 }] },
    })
    const july = await h.api(`${C()}/payroll/runs`, { method: 'POST', body: { period: '2026-07' } })
    expect(july.status, JSON.stringify(july.body)).toBe(201)
    const refused = await h.api(`${C()}/payroll/runs/${july.body.data.id}/post`, { method: 'POST', body: { date: '2026-07-31', payment_ledger_id: cash, default_expense_ledger_id: salary } })
    expect(refused.status).toBe(422)
    expect(refused.body.error.message).toContain('Deduction "TDS" has no ledger')
  })
})
