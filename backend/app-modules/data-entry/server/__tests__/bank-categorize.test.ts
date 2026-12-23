/**
 * Banking → auto-categorize: a person's rule wins, then the built-in rules, then a party named in the line;
 * anything else is left for a person to choose, never Suspense. Committing posts each line once (a second commit skips it).
 */
import { beforeAll, describe, expect, it } from 'vitest'
import type { Session } from '../lib/auth'
import { prisma } from '../lib/prisma'
import { BookkeepingCompanyService as Co } from '../services/BookkeepingCompanyService'
import { BookkeepingBootstrapService } from '../services/BookkeepingBootstrapService'
import { BookkeepingDataService as Data } from '../services/BookkeepingDataService'
import { BookkeepingBankingService as Banking } from '../services/BookkeepingBankingService'
import { BookkeepingBankCategorizeService as Cat } from '../services/BookkeepingBankCategorizeService'
import { startHarness, type Harness } from './harness'

let h: Harness
let s: Session
let co: string
let bank: string
let welfare: string
const ledgerId = (name: string) => h.run(async () => (await prisma.bookkeepingLedger.findFirst({ where: { tallyCompanyId: co, name }, select: { id: true } }))!.id)

beforeAll(async () => {
  h = await startHarness(); s = h.owner.session
  co = await h.run(async () => {
    const c = await Co.create(s, { name: 'Categorize Co', booksBeginFrom: '2026-04-01' })
    await BookkeepingBootstrapService.ensure(c.id)
    await Data.commitImport(s, c.id, 'ledgers', [
      { name: 'HDFC Current', under: 'Bank Accounts', opening_balance: '0', dr_cr: 'dr' },
      { name: 'Ravi Traders', under: 'Sundry Creditors', opening_balance: '0', dr_cr: 'cr' },
      { name: 'Staff Welfare', under: 'Indirect Expenses', opening_balance: '0', dr_cr: 'dr' },
    ])
    return c.id
  })
  bank = await ledgerId('HDFC Current')
  welfare = await ledgerId('Staff Welfare')
  await h.run(() => Banking.importStatement(s, co, bank, [
    { date: '2026-05-02', description: 'BANK CHARGES QTR', debitPaise: 590_00 },
    { date: '2026-05-03', description: 'INTEREST CREDITED', creditPaise: 120_00 },
    { date: '2026-05-04', description: 'NEFT RAVI TRADERS INV 22', debitPaise: 15_000_00 },
    { date: '2026-05-05', description: 'UPI SWIGGY TEAM LUNCH', debitPaise: 1_200_00 },
    { date: '2026-05-06', description: 'UPI 99887766 UNKNOWN', debitPaise: 333_00 },
  ]))
})

describe('bank auto-categorize', () => {
  it('rules can be added, changed and removed; a bad pattern is refused', async () => {
    await expect(h.run(() => Cat.createRule(s, co, { matchPattern: '([', counterLedgerId: welfare }))).rejects.toThrow()
    await expect(h.run(() => Cat.createRule(s, co, { matchPattern: 'x', counterLedgerId: 'nope' }))).rejects.toThrow()
    const r = await h.run(() => Cat.createRule(s, co, { matchPattern: 'swiggy|zomato', counterLedgerId: welfare, label: 'Food' }))
    await h.run(() => Cat.updateRule(s, co, r.id, { priority: 1 }))
    const list = await h.run(() => Cat.listRules(s, co))
    expect(list.find((x) => x.id === r.id)).toMatchObject({ match_pattern: 'swiggy|zomato', counter_ledger_name: 'Staff Welfare', priority: 1 })
    const tmp = await h.run(() => Cat.createRule(s, co, { matchPattern: 'temp', counterLedgerId: welfare }))
    await h.run(() => Cat.deleteRule(s, co, tmp.id))
    expect((await h.run(() => Cat.listRules(s, co))).some((x) => x.id === tmp.id)).toBe(false)
  })

  it('each line gets the right head and direction; the unknown one has none until a person chooses', async () => {
    const { proposals, unresolvedCount } = await h.run(() => Cat.proposeForLedger(s, co, bank))
    const by = (d: string) => proposals.find((p) => p.description.includes(d))!
    expect(by('BANK CHARGES')).toMatchObject({ counterLedgerName: 'Bank Charges', voucherType: 'payment', source: 'default_rule' })
    expect(by('INTEREST')).toMatchObject({ counterLedgerName: 'Interest Income', voucherType: 'receipt' })
    expect(by('RAVI')).toMatchObject({ counterLedgerName: 'Ravi Traders', source: 'party_match' })
    expect(by('SWIGGY')).toMatchObject({ counterLedgerName: 'Staff Welfare', source: 'db_rule' })
    expect(by('UNKNOWN')).toMatchObject({ counterLedgerId: '', source: 'none' })
    expect(unresolvedCount).toBe(1)
  })

  it('commit posts each line once; a second commit skips it; a foreign ledger is refused', async () => {
    const { proposals } = await h.run(() => Cat.proposeForLedger(s, co, bank))
    const pick = proposals.filter((p) => !p.description.includes('UNKNOWN')).map((p) => ({ lineId: p.lineId, counterLedgerId: p.counterLedgerId!, voucherType: p.voucherType }))
    const first = await h.run(() => Cat.commitProposals(s, co, bank, pick))
    expect(first).toMatchObject({ posted: 4, skipped: 0 })
    const again = await h.run(() => Cat.commitProposals(s, co, bank, pick))
    expect(again).toMatchObject({ posted: 0, skipped: 4 })
    const rest = (await h.run(() => Cat.proposeForLedger(s, co, bank))).proposals
    expect(rest).toHaveLength(1)
    const bad = await h.run(() => Cat.commitProposals(s, co, bank, [{ lineId: rest[0]!.lineId, counterLedgerId: crypto.randomUUID(), voucherType: 'payment' }]))
    expect(bad.errors).toHaveLength(1)
    await expect(h.run(() => Cat.proposeForLedger(s, co, crypto.randomUUID()))).rejects.toThrow()
  })
})
