import { beforeAll, describe, expect, it } from 'vitest'
import { startHarness, uid, type Harness } from './harness'
import { fileOpeningBalances } from '../autoOpenings'
import { fileAssets } from '../autoAssets'
import { findCompany } from '../autoBooks'

/**
 * Asset register → Books (autoAssets.ts): a Fixed Assets opening total that equals the register is split into one
 * ledger per asset; printed depreciation posts once; a sale posts at the Books' book value with profit / loss.
 */
let h: Harness
beforeAll(async () => { h = await startHarness() })

const TB = [
  ['Trial Balance as on 31-03-2026'], ['Particulars', 'Debit', 'Credit'],
  ['Capital Account', '', ''], ['Owner Capital', '', '1,00,000'],
  ['Fixed Assets', '', ''], ['Furniture', '80,000', ''],
  ['Cash', '20,000', ''],
  ['Grand Total', '1,00,000', '1,00,000'],
]
const register = {
  as_of: '31/03/2027', period_from: '01/04/2026',
  assets: [
    { name: 'Office Furniture', acquired: '', cost: '', opening: '50,000', additions: '', deletions: '', rate: '10', depreciation: '5,000', closing: '45,000', block: '', life_months: '', acc_dep: '', status: '' },
    { name: 'Computers', acquired: '', cost: '', opening: '30,000', additions: '', deletions: '', rate: '30', depreciation: '9,000', closing: '21,000', block: '', life_months: '', acc_dep: '', status: '' },
  ],
  method: '', method_note: '',
  disposals: [{ name: 'Computers', date: '31/03/2027', sale_value: '25,000', book_value: '', buyer: 'Arun Traders' }],
}

describe('fixed assets from the asset register', () => {
  it('splits the opening, posts depreciation and the sale once', async () => {
    const name = uid('Assets'); const c = await h.client(name)
    expect((await fileOpeningBalances(h.firmId, c.id, name, [{ rows: TB }], 'trial_balance')).state).toBe('set')
    const co = (await findCompany(h.firmId, c.id))!
    const r = await fileAssets(h.firmId, c.id, '11111111-aaaa', register)
    expect(r.state, r.note).toBe('posted')
    const ledgers = await h.prisma.bookkeepingLedger.findMany({ where: { tallyCompanyId: co.id } })
    const opening = (n: string) => Number(ledgers.find((l: { name: string }) => l.name === n)?.openingBalancePaise ?? -1) / 100
    expect(opening('Office Furniture')).toBe(50_000)
    expect(opening('Computers')).toBe(30_000)
    expect(opening('Furniture')).toBe(0)

    const vouchers = async () => (await h.prisma.bookkeepingVoucher.findMany({ where: { tallyCompanyId: co.id, status: 'active' }, include: { entries: { include: { ledger: true } } } }))
    const v1 = await vouchers()
    expect(v1).toHaveLength(3) // two depreciation journals + the sale
    const sale = v1.find((v: { narration: string | null }) => v.narration?.startsWith('Sale of Computers'))!
    const line = (n: string) => sale.entries.find((e: { ledger: { name: string } }) => e.ledger.name === n)
    expect(Number(line('Arun Traders')!.amountPaise)).toBe(2_500_000)
    expect(Number(line('Computers')!.amountPaise)).toBe(2_100_000) // 30,000 − 9,000 depreciation
    expect(Number(line('Profit on Sale of Assets')!.amountPaise)).toBe(400_000)

    // Reading the register again posts nothing twice.
    await fileAssets(h.firmId, c.id, '11111111-aaaa', register)
    expect(await vouchers()).toHaveLength(3)
    // The same register sent again as another document: still nothing twice.
    await fileAssets(h.firmId, c.id, '22222222-bbbb', register)
    expect(await vouchers()).toHaveLength(3)
  })
})
