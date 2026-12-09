import { beforeAll, describe, expect, it } from 'vitest'
import { startHarness, uid, type Harness } from './harness'
import { fileOpeningBalances } from '../autoOpenings'
import { postTdsRows } from '../autoTds'
import { findCompany } from '../autoBooks'

/** TDS journals (autoTds.ts): one deduction posts once, even when two documents (16A and 26AS) both print it. */
let h: Harness
beforeAll(async () => { h = await startHarness() })

const TB = [
  ['Trial Balance as on 31-03-2026'], ['Particulars', 'Debit', 'Credit'],
  ['Capital Account', '', ''], ['Owner Capital', '', '1,00,000'],
  ['Sundry Creditors', '', ''], ['Vel Suppliers', '', '50,000'],
  ['Cash', '1,50,000', ''],
  ['Grand Total', '1,50,000', '1,50,000'],
]

describe('TDS journals', () => {
  it('the same deduction from two documents posts one journal (TDS Payable)', async () => {
    const name = uid('Tds'); const c = await h.client(name)
    expect((await fileOpeningBalances(h.firmId, c.id, name, [{ rows: TB }], 'trial_balance')).state).toBe('set')
    const co = (await findCompany(h.firmId, c.id))!
    const row = { party: 'Vel Suppliers', weDeducted: true, tdsPaise: 1_000_00, date: '2026-05-10', billNo: null, section: '194C' }
    expect((await postTdsRows(h.firmId, c.id, 'aaaaaaaa-16a', [row])).posted).toBe(1)
    expect((await postTdsRows(h.firmId, c.id, 'aaaaaaaa-16a', [row])).posted).toBe(0)
    expect((await postTdsRows(h.firmId, c.id, 'bbbbbbbb-26as', [row])).posted).toBe(0)
    const vs = await h.prisma.bookkeepingVoucher.findMany({ where: { tallyCompanyId: co.id, status: 'active', voucherTypeCode: 'journal' }, include: { entries: { include: { ledger: true } } } })
    const tds = vs.filter((v: { narration: string | null }) => v.narration?.startsWith('TDS'))
    expect(tds).toHaveLength(1)
    const cr = tds[0]!.entries.find((e: { entryType: string }) => e.entryType === 'cr')!
    expect(cr.ledger.name).toBe('TDS Payable')
  })
})
