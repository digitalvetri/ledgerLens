import { randomUUID } from 'node:crypto'
import { beforeAll, describe, expect, it } from 'vitest'
import { deCapturePostings, eq, transactions, withFirm } from '@ledgerlens/db'
import { startHarness, uid, type Harness } from './harness'
import { inBooks, session, syncClientToBooks } from '../autoBooks'
import { BookkeepingReportService } from '../services/BookkeepingReportService'

/**
 * Ledger → Books, bill-wise: an invoice opens its bill, a payment that names the invoice settles it (partly, or up to
 * what is pending — the excess stays on account, never over-settled), a payment naming no invoice stays on account
 * (no invoice is marked settled by guess), and an advance is kept as an advance, not income or expense.
 */
let h: Harness
beforeAll(async () => { h = await startHarness() })

const at = (d: string) => new Date(`${d}T12:00:00+05:30`)
async function entry(clientId: string, t: Partial<typeof transactions.$inferInsert>) {
  return withFirm(h.firmId, async (tx) => {
    const [r] = await tx.insert(transactions).values({
      firmId: h.firmId, clientId, shortId: randomUUID().slice(0, 8), source: 'manual', reviewState: 'auto_approved', txnStatus: 'success', payMode: 'bank_transfer', ...t,
    } as typeof transactions.$inferInsert).returning({ id: transactions.id })
    return r!.id
  }, { userId: h.owner.userId })
}
const sale = (clientId: string, no: string, paise: number, d: string) => entry(clientId, {
  direction: 'inflow', amountPaise: paise, txnAt: at(d), partyName: 'Kumar Yarns', billKind: 'sale', billNo: no,
  billTax: { partyGstin: null, taxablePaise: paise, cgstPaise: null, sgstPaise: null, igstPaise: null },
})

describe('bill-wise settlement in Books', () => {
  it('partial payment, overpayment, on-account and advances', async () => {
    const name = uid('Bill')
    const c = await h.client(name)
    await sale(c.id, 'S/1', 1_180_000, '2026-11-02')
    await sale(c.id, 'S/2', 500_000, '2026-11-03')
    await entry(c.id, { direction: 'inflow', amountPaise: 590_000, txnAt: at('2026-11-10'), partyName: 'Kumar Yarns', category: 'customer', billNo: 'S/1' }) // half of S/1
    await entry(c.id, { direction: 'inflow', amountPaise: 700_000, txnAt: at('2026-11-11'), partyName: 'Kumar Yarns', category: 'customer', billNo: 'S/2' }) // 2,000 more than S/2
    await entry(c.id, { direction: 'inflow', amountPaise: 100_000, txnAt: at('2026-11-12'), partyName: 'Kumar Yarns', category: 'customer' }) // names no invoice
    await entry(c.id, { direction: 'outflow', amountPaise: 2_500_000, txnAt: at('2026-11-13'), partyName: 'Ramco Cotton', category: 'supplier_advance' })

    const r = await syncClientToBooks(h.firmId, c.id)
    expect(r).toMatchObject({ failed: 0, posted: 6 })

    const { companyId } = r as { companyId: string }
    const recv = await inBooks(h.firmId, () => BookkeepingReportService.outstandings(session(h.firmId), companyId, { side: 'receivable', asOf: '2026-11-30' }))
    const kumar = recv.parties.find((p: { ledger_name: string }) => p.ledger_name === 'Kumar Yarns')!
    // S/1: 11,800 − 5,900 = 5,900 pending; S/2 settled in full (only 5,000 of the 7,000 against it).
    expect(kumar.bills.map((b: { bill_ref: string; pending_paise: number }) => [b.bill_ref, b.pending_paise])).toEqual([['S/1', 590_000]])
    // Party total 16,800 − 13,900 received = 2,900; the 2,000 excess and the 1,000 on account are not invoice settlements.
    expect(kumar.total_paise).toBe(290_000)
    expect(kumar.on_account_paise).toBe(290_000 - 590_000)

    const pay = await inBooks(h.firmId, () => BookkeepingReportService.outstandings(session(h.firmId), companyId, { side: 'payable', asOf: '2026-11-30' }))
    const ramco = pay.parties.find((p: { ledger_name: string }) => p.ledger_name === 'Ramco Cotton')!
    expect(ramco.advance_paise).toBe(2_500_000)
    expect(ramco.total_paise).toBe(-2_500_000) // an advance paid: the supplier owes us, not an expense
  })

  it('a payment received before its invoice settles the invoice when it arrives — once, never twice', async () => {
    const c = await h.client(uid('Early'))
    await entry(c.id, { direction: 'inflow', amountPaise: 300_000, txnAt: at('2026-11-01'), partyName: 'Kumar Yarns', category: 'customer' }) // no invoice yet
    const r1 = await syncClientToBooks(h.firmId, c.id)
    const { companyId } = r1 as { companyId: string }
    await sale(c.id, 'S/9', 500_000, '2026-11-05')
    await syncClientToBooks(h.firmId, c.id)
    await syncClientToBooks(h.firmId, c.id) // a second run changes nothing
    const recv = await inBooks(h.firmId, () => BookkeepingReportService.outstandings(session(h.firmId), companyId, { side: 'receivable', asOf: '2026-11-30' }))
    const kumar = recv.parties.find((p: { ledger_name: string }) => p.ledger_name === 'Kumar Yarns')!
    expect(kumar.bills.map((b: { bill_ref: string; pending_paise: number }) => [b.bill_ref, b.pending_paise])).toEqual([['S/9', 200_000]])
    expect(kumar.total_paise).toBe(200_000)
    expect(kumar.on_account_paise ?? 0).toBe(0)
    const receipts = await h.prisma.bookkeepingVoucher.findMany({ where: { tallyCompanyId: companyId, status: 'active', voucherTypeCode: 'receipt' } })
    expect(receipts).toHaveLength(1)
  })

  it('cash book rows: "By Salary" → Salary, "To Kumar Yarns" settles the customer, an unknown name is held, free text names its head', async () => {
    const c = await h.client(uid('Cash'))
    await sale(c.id, 'C/1', 300_000, '2026-11-01')
    await entry(c.id, { direction: 'outflow', amountPaise: 60_000, txnAt: at('2026-11-02'), payMode: 'cash', category: 'cash_book_ledger', remarks: 'Salary' })
    await entry(c.id, { direction: 'inflow', amountPaise: 300_000, txnAt: at('2026-11-03'), payMode: 'cash', category: 'cash_book_ledger', remarks: 'Kumar Yarns' })
    const mystery = await entry(c.id, { direction: 'outflow', amountPaise: 9_000, txnAt: at('2026-11-04'), payMode: 'cash', category: 'cash_book_ledger', remarks: 'Mystery Head' })
    await entry(c.id, { direction: 'outflow', amountPaise: 15_000, txnAt: at('2026-11-05'), payMode: 'cash', category: 'cash_book', remarks: 'Tea expenses' })
    const r = await syncClientToBooks(h.firmId, c.id) as { companyId: string; posted: number; failed: number }
    expect(r).toMatchObject({ posted: 4, failed: 1 })
    const lines = await h.prisma.bookkeepingVoucherEntry.findMany({ where: { voucher: { tallyCompanyId: r.companyId, status: 'active' } }, include: { ledger: { select: { name: true } } } })
    const names = new Set(lines.map((l: { ledger: { name: string } }) => l.ledger.name))
    expect(names.has('Salary')).toBe(true)
    expect(names.has('Staff Welfare')).toBe(true) // tea → Staff Welfare, by the usual heads
    expect(names.has('Mystery Head')).toBe(false)
    const recv = await inBooks(h.firmId, () => BookkeepingReportService.outstandings(session(h.firmId), r.companyId, { side: 'receivable', asOf: '2026-11-30' }))
    expect(recv.parties.find((p: { ledger_name: string }) => p.ledger_name === 'Kumar Yarns')).toBeUndefined() // settled in full
    const [p] = await withFirm(h.firmId, (tx) => tx.select().from(deCapturePostings).where(eq(deCapturePostings.transactionId, mystery)), { userId: h.owner.userId })
    expect(p?.error).toMatch(/names "Mystery Head", which is not a ledger in Books/)
  })
})
