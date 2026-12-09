import { beforeAll, describe, expect, it } from 'vitest'
import { startHarness, uid, type Harness } from './harness'
import { fileOpeningBalances, partyOpeningFromStatement } from '../autoOpenings'
import { findCompany } from '../autoBooks'

/** A party's statement of account closing the day before the books begin sets that party's opening; others do not. */
let h: Harness
beforeAll(async () => { h = await startHarness() })

const TB = [
  ['Trial Balance as on 31-03-2026'], ['Particulars', 'Debit', 'Credit'],
  ['Capital Account', '', ''], ['Owner Capital', '', '1,00,000'],
  ['Sundry Debtors (see list)', '25,000', ''],
  ['Cash', '75,000', ''],
  ['Grand Total', '1,00,000', '1,00,000'],
]

describe('party opening from a statement of account', () => {
  it('sets the opening only when the statement closes the day before the books begin', async () => {
    const name = uid('Stmt'); const c = await h.client(name)
    expect((await fileOpeningBalances(h.firmId, c.id, name, [{ rows: TB }], 'trial_balance')).state).toBe('set')
    const co = (await findCompany(h.firmId, c.id))!
    // A later statement: not an opening.
    expect(await partyOpeningFromStatement(h.firmId, c.id, name, { party: 'Kovai Mills', asOf: '2026-06-30', closingPaise: 25_000_00, side: 'party_owes_business' })).toBeNull()
    // Who owes whom not read: not an opening.
    expect(await partyOpeningFromStatement(h.firmId, c.id, name, { party: 'Kovai Mills', asOf: '2026-03-31', closingPaise: 25_000_00, side: '' })).toBeNull()
    const out = await partyOpeningFromStatement(h.firmId, c.id, name, { party: 'Kovai Mills', asOf: '2026-03-31', closingPaise: 25_000_00, side: 'party_owes_business' })
    expect(out?.state, out?.note).toBe('set')
    const l = await h.prisma.bookkeepingLedger.findFirst({ where: { tallyCompanyId: co.id, name: 'Kovai Mills' } })
    expect([Number(l?.openingBalancePaise), l?.openingBalanceType]).toEqual([25_000_00, 'dr'])
  })
})
