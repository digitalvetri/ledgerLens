/**
 * Day Book totals / paging / filters, and the manual import telling a customer from an income.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import type { Session } from '../lib/auth'
import { BookkeepingCompanyService as Co } from '../services/BookkeepingCompanyService'
import { BookkeepingBootstrapService } from '../services/BookkeepingBootstrapService'
import { BookkeepingDataService as Data } from '../services/BookkeepingDataService'
import { ledgerBalances, trialBalance } from '../engine/balances'
import { isCustomerByReceipts } from '../importPartyEvidence'
import { convertBook } from '../../../ledger/server/book-converter'
import { parseCsv } from '../../ui-auditos/ui'
import { startHarness, type Harness } from './harness'

let h: Harness
let s: Session
beforeAll(async () => { h = await startHarness(); s = h.owner.session })

const company = (name: string) => h.run(async () => {
  const co = await Co.create(s, { name, booksBeginFrom: '2026-04-01' })
  await BookkeepingBootstrapService.ensure(co.id)
  // Cash and Sales, whichever the new company does not have yet (existing names are skipped).
  await Data.commitImport(s, co.id, 'ledgers', [led('Cash', 'Cash-in-Hand'), led('Sales', 'Sales Accounts')])
  return co.id
})
type Row = Record<string, unknown>
const led = (name: string, under: string, opening = '0', dr_cr = 'dr'): Row => ({ name, under, opening_balance: opening, dr_cr })
let k = 0
/** One two-line voucher as import rows. */
const vch = (voucher_type: string, date: string, dr: string, cr: string, amount: number, narration: string): Row[] => {
  const base = { voucher_key: `T${++k}`, voucher_type, date, voucher_number: '', amount: String(amount), narration }
  return [{ ...base, ledger: dr, dr_cr: 'dr' }, { ...base, ledger: cr, dr_cr: 'cr' }]
}
/** Both files through the routes the import page uses. */
async function importFiles(id: string, ledgers: Row[], vouchers: Row[]) {
  const post = async (step: string, body: Row) => {
    const r = await h.api(`/companies/${id}/data/import/${step}`, { method: 'POST', body })
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(300)
    return r.body.data
  }
  const pre = await post('validate', { entity: 'ledgers', rows: ledgers, voucher_lines: vouchers })
  await post('commit', { entity: 'ledgers', rows: ledgers, voucher_lines: vouchers })
  const vpre = await post('validate', { entity: 'vouchers', rows: vouchers })
  const done = await post('commit', { entity: 'vouchers', rows: vouchers })
  const bal = await h.run(() => ledgerBalances(id, {}))
  const of = (n: string) => { const b = bal.find((x) => x.ledgerName === n)!; return [b.groupName, b.closingPaise] }
  return { pre, vpre, done, of, income: bal.filter((b) => b.nature === 'income').reduce((t, b) => t + b.closingPaise, 0) }
}

describe('Day Book', () => {
  let id: string
  let other: string
  const book = async (co: string, q: string) => (await h.api(`/companies/${co}/reports/day-book?${q}`)).body.data
  beforeAll(async () => {
    id = await company('Day Book Co')
    other = await company('Other Co')
    const rows = [
      ...vch('Receipt', '2026-04-10', 'Cash', 'Sales', 100, 'one'),
      ...vch('Receipt', '2026-05-10', 'Cash', 'Sales', 200, 'two'),
      ...vch('Receipt', '2026-05-11', 'Cash', 'Sales', 400, 'to cancel'),
      ...vch('Receipt', '2026-06-10', 'Cash', 'Sales', 800, 'four'),
    ]
    await h.run(() => Data.commitImport(s, id, 'vouchers', rows))
    await h.run(() => Data.commitImport(s, other, 'vouchers', vch('Receipt', '2026-05-10', 'Cash', 'Sales', 9999, 'other company')))
    const v = await h.prisma.bookkeepingVoucher.findFirst({ where: { tallyCompanyId: id, narration: 'to cancel' } })
    const r = await h.api(`/companies/${id}/vouchers/${v!.id}/cancel`, { method: 'POST', body: { reason: 'entered twice' } })
    expect(r.status).toBeLessThan(300)
  })

  it('lists a cancelled voucher when asked, and never adds it', async () => {
    const all = await book(id, 'include_cancelled=true')
    expect(all.items.map((i: { status: string }) => i.status).sort()).toEqual(['active', 'active', 'active', 'cancelled'])
    expect(all.totals).toEqual({ debit_paise: 110_000, credit_paise: 110_000, count: 3, cancelled_count: 1, listed: 4 })
    for (const q of ['', 'include_cancelled=false']) {
      const d = await book(id, q)
      expect(d.items).toHaveLength(3)
      expect(d.totals).toMatchObject({ debit_paise: 110_000, count: 3, listed: 3 })
    }
  })

  it('agrees with the active vouchers, their ledger lines and the trial balance', async () => {
    const { totals } = await book(id, 'include_cancelled=true')
    const lines = await h.prisma.bookkeepingVoucherEntry.findMany({ where: { voucher: { tallyCompanyId: id, status: 'active', deletedAt: null } } })
    const side = (t: string) => lines.filter((l) => l.entryType === t).reduce((n, l) => n + Number(l.amountPaise), 0)
    expect([totals.debit_paise, totals.credit_paise]).toEqual([side('dr'), side('cr')])
    const tb = await h.run(() => trialBalance(id, {}))
    expect(tb.rows.reduce((n, r) => n + r.debitPaise, 0)).toBe(totals.debit_paise)
    expect(tb.rows.reduce((n, r) => n + r.creditPaise, 0)).toBe(totals.credit_paise)
  })

  it('keeps to the dates (both ends included) and the company', async () => {
    const may = await book(id, 'from=2026-05-10&to=2026-05-11&include_cancelled=true')
    expect(may.items).toHaveLength(2)
    expect(may.totals).toMatchObject({ debit_paise: 20_000, count: 1, cancelled_count: 1 })
    expect((await book(other, '')).totals).toMatchObject({ debit_paise: 999_900, count: 1, cancelled_count: 0 })
  })

  it('totals cover every page, and the pages hold each voucher once', async () => {
    const seen: string[] = []
    for (const offset of [0, 2, 4]) {
      const p = await book(id, `limit=2&offset=${offset}&include_cancelled=true`)
      expect(p.totals).toMatchObject({ debit_paise: 110_000, listed: 4 })
      seen.push(...p.items.map((i: { voucher_id: string }) => i.voucher_id))
    }
    expect(seen).toHaveLength(4)
    expect(new Set(seen).size).toBe(4)
  })
})

describe('Import: customer, supplier, sales, receipt', () => {
  it('a converted day book whose ledger column holds customers: they are debtors, sales stay income', async () => {
    const csv = [
      'Date,Particulars,Ledger,Voucher No,Withdrawal,Deposit',
      '01-10-2026,Cash sales for the day,Sales,R-1,,18500.00',
      '03-10-2026,Office rent for October,Rent,P-1,12000.00,',
      '06-10-2026,NEFT received from Arun Stores,Arun Stores,R-2,,25000.00',
      '08-10-2026,Commission received,Commission,R-4,,700.00',
      '12-10-2026,UPI paid to Vel Agencies,Vel Agencies,P-3,15000.00,',
      '21-10-2026,Received from Kovai Textiles,Kovai Textiles,R-3,,32000.00',
    ].join('\n')
    const c = await convertBook(Buffer.from(csv), 'day.csv', { account: 'Main Bank', kind: 'bank', debitMeans: 'out' })
    const r = await importFiles(await company('Converted'), parseCsv(c.ledgersCsv).rows, parseCsv(c.vouchersCsv).rows)
    expect(r.done).toMatchObject({ posted: 6, failed: 0 })
    expect(r.of('Arun Stores')).toEqual(['Sundry Debtors', -2_500_000])
    expect(r.of('Kovai Textiles')).toEqual(['Sundry Debtors', -3_200_000])
    expect(r.of('Commission')).toEqual(['Indirect Incomes', -70_000])
    expect(r.of('Sales')).toEqual(['Sales Accounts', -1_850_000])
    expect(r.income).toBe(-1_920_000) // sales + commission only
    expect(r.of('Vel Agencies')[0]).toBe('Indirect Expenses') // a payee is not guessed to be a supplier
    // The person is told before importing.
    expect(r.pre.issues.filter((i: { field?: string }) => i.field === 'under')).toHaveLength(2)
    expect(r.pre.invalid_rows).toBe(0)
  })

  it('a receipt reduces what an existing customer owes, a payment what is owed to an existing supplier', async () => {
    const id = await company('Existing parties')
    await h.run(() => Data.commitImport(s, id, 'ledgers', [led('Arun Stores', 'Sundry Debtors', '40000'), led('Vel Agencies', 'Sundry Creditors', '20000', 'cr')]))
    const r = await importFiles(id, [led('Arun Stores', 'Indirect Incomes'), led('Vel Agencies', 'Indirect Expenses')], [
      ...vch('Receipt', '2026-10-06', 'Cash', 'Arun Stores', 25000, 'NEFT received from Arun Stores'),
      ...vch('Payment', '2026-10-12', 'Vel Agencies', 'Cash', 15000, 'UPI paid to Vel Agencies'),
    ])
    expect(r.of('Arun Stores')).toEqual(['Sundry Debtors', 1_500_000])
    expect(r.of('Vel Agencies')).toEqual(['Sundry Creditors', -500_000])
    expect(r.income).toBe(0)
  })

  it('without proof the file\'s own group stays, and the voucher check says so', async () => {
    const id = await company('No proof')
    const lines = vch('Receipt', '2026-10-06', 'Cash', 'Arun Stores', 25000, 'NEFT received from Arun Stores')
    await h.run(() => Data.commitImport(s, id, 'ledgers', [led('Arun Stores', 'Indirect Incomes')]))
    const r = await h.api(`/companies/${id}/data/import/validate`, { method: 'POST', body: { entity: 'vouchers', rows: lines } })
    expect(r.body.data.invalid_rows).toBe(0)
    expect(r.body.data.issues[0].message).toMatch(/change the ledger's group to Sundry Debtors/)
  })

  it('only a receipt from that very name proves a customer', () => {
    const line = (ledger: string, narration: string, voucher_type = 'Receipt', dr_cr = 'cr') => ({ ledger, narration, voucher_type, dr_cr })
    const is = (name: string, ...n: string[]) => isCustomerByReceipts(name, n.map((x) => line(name, x)))
    expect(is('Ravi Kumar', 'Ravi Kumar · Received from Ravi Kumar')).toBe(true)
    expect(is('Kumar Sales Corporation', 'NEFT from Kumar Sales Corporation')).toBe(true)
    expect(is('Scrap Sales', 'Received from scrap sales')).toBe(false)
    expect(is('Commission', 'Received from commission')).toBe(false)
    expect(is('Ravi Kumar', 'Loan received from Ravi Kumar')).toBe(false)
    expect(is('Ravi Kumar', 'Refund received from Ravi Kumar')).toBe(false)
    expect(is('Ravi Kumar', 'Received from Suresh')).toBe(false)
    expect(is('Ravi Kumar', 'Received from Ravi Kumar', 'Exhibition stall')).toBe(false) // one line that does not name them
    expect(isCustomerByReceipts('Ravi Kumar', [line('Ravi Kumar', 'Received from Ravi Kumar'), line('Ravi Kumar', 'Paid', 'Payment', 'dr')])).toBe(false)
    expect(isCustomerByReceipts('Ravi Kumar', [])).toBe(false)
  })
})
