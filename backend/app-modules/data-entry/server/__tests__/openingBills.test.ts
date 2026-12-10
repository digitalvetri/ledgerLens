import { beforeAll, describe, expect, it } from 'vitest'
import { startHarness, uid, type Harness } from './harness'
import { fileOpeningBalances } from '../autoOpenings'
import { findCompany, inBooks, session } from '../autoBooks'
import { postVoucher } from '../engine/posting'
import { BookkeepingReportService } from '../services/BookkeepingReportService'

/**
 * Bill-wise opening balances: a trial balance sets the totals, then the bill-wise debtors list (same date) keeps each
 * pending bill. The outstanding report shows the bills, a receipt settles one bill by bill, and a bill cannot be
 * settled beyond what was pending.
 */
let h: Harness
beforeAll(async () => { h = await startHarness() })

const TB = [
  ['Trial Balance as on 31-03-2026'], ['Particulars', 'Debit', 'Credit'],
  ['Capital Account', '', ''], ['Owner Capital', '', '1,15,000'],
  ['Sundry Debtors', '', ''], ['Kumar Yarns', '15,000', ''],
  ['HDFC Bank CA 7788', '1,00,000', ''],
  ['Grand Total', '1,15,000', '1,15,000'],
]
const LIST = [
  ['Sundry Debtors opening as on 31-03-2026'],
  ['Party Name', 'Bill No', 'Bill Date', 'Amount'],
  ['Kumar Yarns', 'LE/90', '12-02-2026', '10,000'],
  ['Kumar Yarns', 'LE/97', '', '5,000'],
]

describe('bill-wise opening balances', () => {
  it('keeps each pending bill, shows it outstanding, and settles it bill by bill', async () => {
    const name = uid('OpenBills'); const c = await h.client(name)
    expect((await fileOpeningBalances(h.firmId, c.id, name, [{ rows: TB }], 'trial_balance')).state).toBe('set')
    const r = await fileOpeningBalances(h.firmId, c.id, name, [{ rows: LIST }], 'debtors', null, true, null)
    expect(r.state).toBe('set')
    expect(r.note).toMatch(/2 pending bill\(s\) kept bill-wise/)
    // Read again: nothing doubles.
    expect((await fileOpeningBalances(h.firmId, c.id, name, [{ rows: LIST }], 'debtors', null, true, null)).note).not.toMatch(/kept bill-wise|different figure/)
    const co = (await findCompany(h.firmId, c.id))!
    const kept = await h.prisma.bookkeepingOpeningBill.findMany({ where: { tallyCompanyId: co.id } })
    expect(kept.map((b: { billRef: string; billDate: string | null; asOf: string }) => [b.billRef, b.billDate, b.asOf]).sort()).toEqual([['LE/90', '2026-02-12', '2026-03-31'], ['LE/97', null, '2026-03-31']])

    const out = await inBooks(h.firmId, () => BookkeepingReportService.outstandings(session(h.firmId), co.id, { side: 'receivable', asOf: '2026-04-30' }))
    const ky = out.parties.find((p: { ledger_name: string }) => p.ledger_name === 'Kumar Yarns')!
    expect(ky.bills.map((b: { bill_ref: string; pending_paise: number }) => [b.bill_ref, b.pending_paise]).sort()).toEqual([['LE/90', 1_000_000], ['LE/97', 500_000]])
    expect(ky.on_account_paise).toBe(0)

    const ledgers = await h.prisma.bookkeepingLedger.findMany({ where: { tallyCompanyId: co.id } })
    const id = (n: string) => ledgers.find((l: { name: string }) => l.name === n)!.id
    const receipt = (ref: string, paise: number) => inBooks(h.firmId, () => postVoucher(co.id, {
      voucherTypeCode: 'receipt', date: '2026-04-15', partyLedgerId: id('Kumar Yarns'), narration: 'test receipt',
      entries: [
        { ledgerId: id('HDFC Bank CA 7788'), entryType: 'dr', amountPaise: paise },
        { ledgerId: id('Kumar Yarns'), entryType: 'cr', amountPaise: paise, isPartyLedger: true, billAllocations: [{ billRef: ref, method: 'against', amountPaise: paise }] },
      ],
    } as never, null))
    await receipt('LE/90', 400_000)
    await expect(receipt('LE/97', 600_000)).rejects.toThrow(/pending/)
    const after = await inBooks(h.firmId, () => BookkeepingReportService.outstandings(session(h.firmId), co.id, { side: 'receivable', asOf: '2026-04-30' }))
    const ky2 = after.parties.find((p: { ledger_name: string }) => p.ledger_name === 'Kumar Yarns')!
    expect(ky2.total_paise).toBe(1_100_000)
    expect(ky2.bills.map((b: { bill_ref: string; pending_paise: number }) => [b.bill_ref, b.pending_paise]).sort()).toEqual([['LE/90', 600_000], ['LE/97', 500_000]])
  })
})
