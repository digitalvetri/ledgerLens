import { beforeAll, describe, expect, it } from 'vitest'
import { startHarness, uid, type Harness } from './harness'
import { PL_LEDGER, fileOpeningBalances } from '../autoOpenings'
import { findCompany } from '../autoBooks'

/**
 * Client Documents → Books opening balances (autoOpenings.ts): a balanced previous-year trial balance sets every
 * ledger's opening (creating the Books company and missing ledgers), last year's income / expenses go to P&L as one
 * balance, and nothing is ever forced: an unbalanced file or a ledger a person already set differently is held.
 */
let h: Harness
beforeAll(async () => { h = await startHarness() })

const TB = [
  ['Sakthi Fabrics'], ['Trial Balance as on 31-03-2026'], [],
  ['Particulars', 'Debit', 'Credit'],
  ['Capital Account', '', ''], ['Ravi Capital', '', '5,00,000.00'],
  ['Sundry Debtors', '', ''], ['Kumar Yarns', '1,20,000', ''],
  ['Sundry Creditors', '', ''], ['Ramco Cotton', '', '80,000'],
  ['HDFC Bank CA 7788', '3,42,000', ''], ['Cash', '8,000', ''], ['Furniture', '80,000', ''],
  ['Sales Accounts', '', ''], ['Sales', '', '2,00,000'],
  ['Indirect Expenses', '', ''], ['Rent', '2,30,000', ''],
  ['Grand Total', '7,80,000', '7,80,000'],
]

const openings = async (companyId: string) =>
  new Map((await h.prisma.bookkeepingLedger.findMany({ where: { tallyCompanyId: companyId } }))
    .map((l: { name: string; openingBalancePaise: unknown; openingBalanceType: string }) => [l.name, `${Number(l.openingBalancePaise) / 100} ${l.openingBalanceType}`]))

describe('opening balances from a trial balance', () => {
  it('sets each ledger opening; old income / expenses carry to P&L as one balance', async () => {
    const name = uid('Open'); const c = { ...(await h.client(name)), name }
    const r = await fileOpeningBalances(h.firmId, c.id, c.name, [{ rows: TB }], 'trial_balance')
    expect(r.state).toBe('set')
    const co = await findCompany(h.firmId, c.id)
    expect(co?.booksBeginFrom).toBe('2026-04-01')
    const o = await openings(co!.id)
    expect(o.get('Ravi Capital')).toBe('500000 cr')
    expect(o.get('Kumar Yarns')).toBe('120000 dr')
    expect(o.get('Ramco Cotton')).toBe('80000 cr')
    expect(o.get('Furniture')).toBe('80000 dr')
    expect(o.get(PL_LEDGER)).toBe('30000 dr') // rent 2,30,000 − sales 2,00,000 = loss 30,000
    expect(o.get('Rent') ?? 'none').not.toMatch(/^[1-9]/) // not carried forward

    // Safe to run again: same figures, nothing changes or doubles.
    expect((await fileOpeningBalances(h.firmId, c.id, c.name, [{ rows: TB }], 'trial_balance')).state).toBe('set')
    expect(await openings(co!.id)).toEqual(o)

    // A different figure for a ledger already set is never overwritten.
    const changed = TB.map((row) => (row[0] === 'Cash' ? ['Cash', '9,000', ''] : row[0] === 'Grand Total' ? ['Grand Total', '7,81,000', '7,81,000'] : row[0] === 'Sales' ? ['Sales', '', '2,01,000'] : row))
    const held = await fileOpeningBalances(h.firmId, c.id, c.name, [{ rows: changed }], 'trial_balance')
    expect(held.state).toBe('held')
    expect(held.note).toMatch(/Cash/)
    expect((await openings(co!.id)).get('Cash')).toBe('8000 dr')
  })

  it('an unbalanced trial balance is held with the difference, never forced via Suspense', async () => {
    const name = uid('Unbal'); const c = { ...(await h.client(name)), name }
    const bad = TB.map((row) => (row[0] === 'Cash' ? ['Cash', '7,000', ''] : row))
    const r = await fileOpeningBalances(h.firmId, c.id, c.name, [{ rows: bad }], 'trial_balance')
    expect(r).toMatchObject({ state: 'held' })
    expect(r.note).toMatch(/difference ₹1,000/)
    expect(await findCompany(h.firmId, c.id)).toBeFalsy()
  })
})
